import { describe, expect, it, vi } from 'vitest';
vi.mock('./gemini', () => ({ generateGeminiText: vi.fn() }));
import { generateGeminiText } from './gemini';
import { FactChecker } from './fact-checker';

describe('FactChecker', () => {
  it('extracts and verifies claims', async () => {
    vi.mocked(generateGeminiText).mockResolvedValueOnce('{"claims":[{"statement":"X is supported.","source_urls":["https://example.com"]}]}').mockResolvedValueOnce('{"status":"verified_true","confidence_score":0.9,"verification_reason":"Supported."}');
    const output = await new FactChecker().execute({ session_id: 's', query: 'topic', iteration: 1, sources: [{ url: 'https://example.com', title: 'Example', domain: 'example.com', domain_authority: 0.6, relevance_score: 0.8, snippet: 'X is supported.' }] });
    expect(output.claims[0].status).toBe('verified_true');
  });
});