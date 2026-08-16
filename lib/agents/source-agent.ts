import type { SourceAgentInput, SourceAgentOutput } from '@/types';
import { requestWithResilience } from './resilience';
import { generateGeminiText } from './gemini';

type TavilyResult = { url: string; title?: string; content?: string; score?: number };

export class SourceAgent {
  async execute(input: SourceAgentInput): Promise<SourceAgentOutput> {
    const startedAt = Date.now();
    const queryVectors = await this.expandQuery(input);
    const results = await Promise.all(queryVectors.map((query) => this.search(query)));
    const byUrl = new Map<string, SourceAgentOutput['sources'][number]>();
    for (const result of results.flat()) {
      try {
        const domain = new URL(result.url).hostname.replace(/^www\./, '');
        const relevance = clamp(result.score ?? 0.5);
        const source = { url: result.url, title: result.title || domain, domain, domain_authority: domainAuthority(domain), relevance_score: relevance, snippet: result.content || '' };
        const prior = byUrl.get(result.url);
        if (!prior || source.relevance_score > prior.relevance_score) byUrl.set(result.url, source);
      } catch { /* Malformed third-party result: discard it. */ }
    }
    return { session_id: input.session_id, iteration: input.iteration, sources: [...byUrl.values()].sort((a, b) => b.relevance_score - a.relevance_score).slice(0, 20), query_vectors_used: queryVectors, execution_time_ms: Date.now() - startedAt };
  }

  private async expandQuery(input: SourceAgentInput) {
    const feedback = input.feedback?.weak_claims.map((claim) => claim.targeted_search_query) ?? [];
    if (feedback.length) return [...new Set(feedback)].slice(0, 6);
    const fallback = [input.query, `${input.query} official report`, `${input.query} primary source data`, `${input.query} evidence analysis`];
    try {
      const text = await generateGeminiText(`Expand this research query into up to 4 diverse web-search vectors. Return JSON only: {"queries":["..."]}. Query: ${input.query}`);
      const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '{}') as { queries?: unknown };
      const queries = Array.isArray(parsed.queries) ? parsed.queries.filter((query): query is string => typeof query === 'string' && query.trim().length > 0) : [];
      return [...new Set([input.query, ...queries])].slice(0, 6);
    } catch { return [...new Set(fallback)]; }
  }

  private async search(query: string): Promise<TavilyResult[]> {
    const key = process.env.TAVILY_API_KEY;
    if (!key) throw new Error('Missing required environment variable: TAVILY_API_KEY');
    const response = await requestWithResilience('search', 'https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ query, search_depth: 'advanced', max_results: 6, include_answer: false }) });
    if (!response.ok) throw new Error(`Search API failed with HTTP ${response.status}`);
    const body = await response.json() as { results?: TavilyResult[] };
    return body.results ?? [];
  }
}

function clamp(value: number) { return Math.max(0, Math.min(1, value)); }
function domainAuthority(domain: string) {
  return /\.(gov|edu|int|org)$/.test(domain) ? 0.9 : /(?:nature|who\.int|reuters|apnews)/.test(domain) ? 0.85 : 0.65;
}

export const sourceAgent = new SourceAgent();
