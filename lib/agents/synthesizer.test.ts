import { describe, expect, it, vi } from 'vitest';
vi.mock('./gemini', () => ({ streamGeminiText: vi.fn() }));
import { streamGeminiText } from './gemini';
import { Synthesizer } from './synthesizer';

describe('Synthesizer', () => {
  it('streams markdown and returns a report', async () => {
    vi.mocked(streamGeminiText).mockImplementation(async (_prompt, onChunk) => { await onChunk('Evidence summary.'); return 'Evidence summary.'; });
    const chunks: string[] = []; const output = await new Synthesizer((chunk) => { chunks.push(chunk); }).execute({ session_id: 's', query: 'topic', iteration_count: 1, sources: [{ url: 'https://example.com', title: 'Example', domain: 'example.com', domain_authority: 0.6, relevance_score: 0.8, snippet: 'Evidence' }], verified_claims: [{ id: 'claim', statement: 'Evidence exists.', status: 'verified_true', confidence_score: 0.9, verification_reason: 'Supported', source_urls: ['https://example.com'], iteration: 1 }] });
    expect(output.report.detailed_analysis_markdown).toContain('Evidence summary.'); expect(chunks.length).toBeGreaterThan(0);
  });
});