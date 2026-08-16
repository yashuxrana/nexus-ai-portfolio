import pLimit from 'p-limit';
import type { ClaimItem, ClaimVerificationStatus, FactCheckerInput, FactCheckerOutput } from '@/types';
import { generateGeminiText } from './gemini';

type ParsedClaim = { statement: string; source_urls?: string[] };

export class FactChecker {
  async execute(input: FactCheckerInput): Promise<FactCheckerOutput> {
    const started = Date.now();
    const extracted = await this.extract(input);
    const candidates: ClaimItem[] = [
      ...(input.previous_claims ?? []).map((claim) => ({ ...claim, iteration: input.iteration })),
      ...extracted.map((claim) => ({ id: crypto.randomUUID(), statement: claim.statement, status: 'unverified' as const, confidence_score: 0, verification_reason: '', source_urls: claim.source_urls ?? [], iteration: input.iteration })),
    ];
    const limit = pLimit(3);
    const claims = await Promise.all(candidates.map((claim) => limit(() => this.verify(claim, input.sources))));
    const overall_confidence = claims.length ? claims.reduce((sum, claim) => sum + claim.confidence_score, 0) / claims.length : 0;
    const weak = claims.filter((claim) => claim.confidence_score < 0.7 || claim.status === 'contradictory' || claim.status === 'insufficient_evidence');
    return { session_id: input.session_id, iteration: input.iteration, claims, overall_confidence, needs_feedback: weak.length > 0, feedback: weak.length ? { trigger_reason: weak.some((claim) => claim.status === 'contradictory') ? 'contradictory_claims' : 'weak_evidence', weak_claims: weak.map((claim) => ({ claim_id: claim.id, statement: claim.statement, current_confidence: claim.confidence_score, targeted_search_query: claim.feedback_query || `${claim.statement} primary source evidence` })), iteration: input.iteration, delta_confidence: 0 } : undefined, execution_time_ms: Date.now() - started };
  }

  private async extract(input: FactCheckerInput): Promise<ParsedClaim[]> {
    const content = await generateGeminiText(`Extract atomic claims from these sources for '${input.query}'. Return JSON {"claims":[{"statement":"...","source_urls":["..."]}]}.\n${input.sources.map((source) => `${source.url}: ${source.snippet}`).join('\n')}`);
    return (JSON.parse(objectJson(content)).claims ?? []) as ParsedClaim[];
  }

  private async verify(claim: ClaimItem, sources: FactCheckerInput['sources']): Promise<ClaimItem> {
    try {
      const value = JSON.parse(objectJson(await generateGeminiText(`Verify claim using only sources. Return JSON {"status":"verified_true|verified_false|partially_verified|insufficient_evidence|contradictory","confidence_score":0..1,"verification_reason":"...","feedback_query":"..."}. Claim: ${claim.statement}\n${sources.map((source) => `${source.url}: ${source.snippet}`).join('\n')}`))) as Partial<ClaimItem>;
      const status = isStatus(value.status) ? value.status : 'insufficient_evidence';
      return { ...claim, status, confidence_score: Math.max(0, Math.min(1, Number(value.confidence_score) || 0)), verification_reason: value.verification_reason || 'No verification rationale returned.', feedback_query: value.feedback_query };
    } catch { return { ...claim, status: 'insufficient_evidence', confidence_score: 0, verification_reason: 'Verification service unavailable.', feedback_query: `${claim.statement} primary source evidence` }; }
  }
}

function objectJson(value: string) { return value.match(/\{[\s\S]*\}/)?.[0] ?? '{}'; }
function isStatus(value: unknown): value is ClaimVerificationStatus { return typeof value === 'string' && ['verified_true', 'verified_false', 'partially_verified', 'insufficient_evidence', 'contradictory'].includes(value); }
export const factChecker = new FactChecker();
