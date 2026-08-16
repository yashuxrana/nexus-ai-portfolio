import { describe, expect, it, vi } from 'vitest';
vi.mock('./gemini', () => ({ generateGeminiText: vi.fn() }));
import { generateGeminiText } from './gemini';
import { SourceAgent } from './source-agent';

describe('SourceAgent', () => {
  it('expands a query and de-duplicates search results', async () => {
    process.env.TAVILY_API_KEY = 'test';
    vi.mocked(generateGeminiText).mockResolvedValue('{"queries":["test topic evidence","test topic official report"]}');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: [{ url: 'https://example.gov/a', title: 'A', content: 'Evidence', score: 0.9 }] }), { status: 200 })));
    const output = await new SourceAgent().execute({ session_id: 'session', query: 'test topic', iteration: 1 });
    expect(output.query_vectors_used.length).toBeGreaterThan(1); expect(output.sources).toHaveLength(1); expect(output.sources[0].domain_authority).toBe(0.9);
  });
});