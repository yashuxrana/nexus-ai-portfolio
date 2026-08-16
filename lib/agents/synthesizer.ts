import type { FinalReport, SynthesizerInput, SynthesizerOutput } from '@/types';
import { streamGeminiText } from './gemini';

export type ReportChunkListener = (chunk: string, section: 'executive_summary' | 'key_findings' | 'detailed_analysis' | 'citations') => void | Promise<void>;
export class Synthesizer {
  constructor(private readonly onChunk?: ReportChunkListener) {}
  async execute(input: SynthesizerInput): Promise<SynthesizerOutput> {
    const started = Date.now();
    const claims = input.verified_claims.filter((claim) => claim.status !== 'verified_false');
    const citations = input.sources.map((source, citation_id) => ({ citation_id: citation_id + 1, url: source.url, title: source.title, domain: source.domain }));
    const markdown = await this.stream(`Write a concise Markdown research report about '${input.query}', using only these verified claims: ${claims.map((claim) => claim.statement).join('; ')}. Cite only these sources: ${citations.map((citation) => `[${citation.citation_id}] ${citation.url}`).join(', ')}.`);
    const executive_summary = markdown.replace(/^#+.*$/m, '').trim().split(/\n\s*\n/)[0] || 'Evidence was synthesized from the cited sources.';
    const key_findings = claims.slice(0, 5).map((claim) => claim.statement);
    await this.onChunk?.(executive_summary, 'executive_summary'); await this.onChunk?.(key_findings.map((item) => `- ${item}`).join('\n'), 'key_findings'); await this.onChunk?.(citations.map((item) => `[${item.citation_id}] ${item.title} — ${item.url}`).join('\n'), 'citations');
    const report: FinalReport = { title: input.query, executive_summary, key_findings, claim_matrix: claims.map((claim) => ({ claim: claim.statement, status: claim.status, confidence: claim.confidence_score, supporting_source_urls: claim.source_urls })), detailed_analysis_markdown: markdown, citations, confidence_overall: claims.length ? claims.reduce((sum, claim) => sum + claim.confidence_score, 0) / claims.length : 0 };
    return { session_id: input.session_id, report, execution_time_ms: Date.now() - started };
  }
  private async stream(prompt: string) {
    return streamGeminiText(`Synthesize only supplied evidence. ${prompt}`, (chunk) => this.onChunk?.(chunk, 'detailed_analysis'));
  }
}
