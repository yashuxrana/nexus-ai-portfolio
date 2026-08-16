import { getSupabaseServiceClient } from '@/lib/supabase/client';
import { sourceAgent } from '@/lib/agents/source-agent';
import { factChecker } from '@/lib/agents/fact-checker';
import { Synthesizer } from '@/lib/agents/synthesizer';
import type { ClaimItem, SSEEvent, SessionMetrics } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const encoder = new TextEncoder();

export async function POST(request: Request) {
  let body: { query?: unknown; approach?: unknown };
  try { body = await request.json() as { query?: unknown; approach?: unknown }; } catch { return Response.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  if (typeof body.query !== 'string' || !body.query.trim()) return Response.json({ error: 'query is required.' }, { status: 400 });
  const query = body.query;
  if (body.approach && body.approach !== 'sequential_feedback_loop') return Response.json({ error: 'Only sequential_feedback_loop is supported.' }, { status: 400 });
  const db = getSupabaseServiceClient();
  const { data: session, error } = await db.from('research_sessions').insert({ query: query.trim(), approach: 'sequential_feedback_loop', status: 'sourcing' }).select('id').single();
  if (error || !session) return Response.json({ error: error?.message ?? 'Unable to create session.' }, { status: 500 });
  const sessionId = session.id as string;
  const stream = new ReadableStream({ start(controller) { void run(controller, sessionId, query.trim()); } });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' } });
}

async function run(controller: ReadableStreamDefaultController, sessionId: string, query: string) {
  const db = getSupabaseServiceClient(); const started = Date.now(); let totalSources = 0; let allClaims: ClaimItem[] = []; let previousConfidence = 0; let feedback: Parameters<typeof sourceAgent.execute>[0]['feedback']; let passes = 0;
  const emit = (event: SSEEvent) => controller.enqueue(encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify({ session_id: event.session_id, timestamp: event.timestamp, data: event.data })}\n\n`));
  const event = <T extends SSEEvent['event']>(name: T, data: Extract<SSEEvent, { event: T }>['data']) => emit({ event: name, session_id: sessionId, timestamp: new Date().toISOString(), data } as Extract<SSEEvent, { event: T }>);
  const log = (agent_role: 'source_agent' | 'fact_checker' | 'synthesizer', step_name: string, iteration: number, latency_ms: number, status: 'success' | 'warning' | 'error', payload_summary?: Record<string, unknown>) => db.from('agent_execution_logs').insert({ session_id: sessionId, agent_role, step_name, iteration, latency_ms, status, payload_summary: payload_summary ?? {} });
  try {
    for (let iteration = 1; iteration <= 3; iteration += 1) {
      passes = iteration;
      await db.from('research_sessions').update({ status: iteration === 1 ? 'sourcing' : 'feedback_loop' }).eq('id', sessionId);
      event('session_status', { status: iteration === 1 ? 'sourcing' : 'feedback_loop', approach: 'sequential_feedback_loop', iteration, message: iteration === 1 ? 'Discovering sources.' : 'Re-searching only weak claim deltas.' });
      event('agent_step', { agent_role: 'source_agent', step_name: 'source_discovery', status: 'started', progress_percentage: 10, iteration });
      const sourced = await sourceAgent.execute({ session_id: sessionId, query, iteration, feedback });
      const { data: storedSources, error: sourceError } = await db.from('research_sources').insert(sourced.sources.map((source) => ({ ...source, session_id: sessionId, iteration }))).select('id,url'); if (sourceError) throw sourceError;
      totalSources += sourced.sources.length; await log('source_agent', 'source_discovery', iteration, sourced.execution_time_ms, 'success', { query_vectors_used: sourced.query_vectors_used, source_count: sourced.sources.length });
      sourced.sources.forEach((source, index) => event('source_discovered', { source: { url: source.url, title: source.title, domain: source.domain, domain_authority: source.domain_authority, relevance_score: source.relevance_score }, total_sources_so_far: totalSources - sourced.sources.length + index + 1, iteration }));
      event('agent_step', { agent_role: 'source_agent', step_name: 'source_discovery', status: 'completed', progress_percentage: 35, iteration });
      await db.from('research_sessions').update({ status: 'fact_checking' }).eq('id', sessionId); event('session_status', { status: 'fact_checking', approach: 'sequential_feedback_loop', iteration, message: 'Checking extracted claims.' });
      const checked = await factChecker.execute({ session_id: sessionId, query, iteration, sources: sourced.sources, previous_claims: feedback ? allClaims.filter((claim) => feedback!.weak_claims.some((weak) => weak.claim_id === claim.id)) : undefined });
      const sourceIds = new Map((storedSources ?? []).map((source) => [source.url as string, source.id as string]));
      const { error: claimError } = await db.from('research_claims').insert(checked.claims.map((claim) => ({ session_id: sessionId, statement: claim.statement, status: claim.status, confidence_score: claim.confidence_score, verification_reason: claim.verification_reason, source_ids: claim.source_urls.map((url) => sourceIds.get(url)).filter(Boolean), iteration, feedback_query: claim.feedback_query }))); if (claimError) throw claimError;
      await log('fact_checker', 'claim_verification', iteration, checked.execution_time_ms, 'success', { claim_count: checked.claims.length, overall_confidence: checked.overall_confidence });
      checked.claims.forEach((claim, index) => event('claim_verified', { claim, verified_count: index + 1, total_claims: checked.claims.length, iteration }));
      allClaims = mergeClaims(allClaims, checked.claims); const delta = checked.overall_confidence - previousConfidence; previousConfidence = checked.overall_confidence;
      if (!checked.needs_feedback || iteration === 3 || (iteration > 1 && delta < 0.10)) break;
      feedback = { ...checked.feedback!, delta_confidence: delta }; event('feedback_triggered', { iteration, max_iterations: 2, reason: `Evidence quality gate requires targeted re-search (Î” confidence ${delta.toFixed(2)}).`, weak_claims_count: feedback.weak_claims.length, targeted_queries: feedback.weak_claims.map((claim) => claim.targeted_search_query) });
    }
    await db.from('research_sessions').update({ status: 'synthesizing' }).eq('id', sessionId); event('session_status', { status: 'synthesizing', approach: 'sequential_feedback_loop', iteration: passes, message: 'Synthesizing final report.' });
    const synthesizer = new Synthesizer((chunk, section) => event('report_chunk', { chunk, section }));
    const result = await synthesizer.execute({ session_id: sessionId, query, sources: (await db.from('research_sources').select('url,title,domain,domain_authority,relevance_score,snippet').eq('session_id', sessionId)).data ?? [], verified_claims: allClaims, iteration_count: passes });
    await log('synthesizer', 'report_synthesis', passes, result.execution_time_ms, 'success');
    const metrics: SessionMetrics = { total_input_tokens: 0, total_output_tokens: 0, total_cost_usd: 0, execution_time_ms: Date.now() - started, iteration_count: passes, total_sources_found: totalSources, total_claims_extracted: allClaims.length, verified_claims_count: allClaims.filter((claim) => claim.status === 'verified_true').length, unverified_claims_count: allClaims.filter((claim) => claim.status === 'insufficient_evidence').length };
    await db.from('research_sessions').update({ status: 'completed', final_report: result.report, metrics }).eq('id', sessionId); event('session_complete', { final_report: result.report, metrics });
  } catch (cause) { const message = cause instanceof Error ? cause.message : 'Unknown research failure'; await db.from('research_sessions').update({ status: 'failed', error_message: message }).eq('id', sessionId); event('session_error', { error_code: 'RESEARCH_FAILED', error_message: message, recoverable: true }); }
  finally { controller.close(); }
}
function mergeClaims(existing: ClaimItem[], additions: ClaimItem[]) { const byId = new Map(existing.map((claim) => [claim.id, claim])); additions.forEach((claim) => byId.set(claim.id, claim)); return [...byId.values()]; }
