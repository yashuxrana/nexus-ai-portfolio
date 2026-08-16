# Multi-Agent Research System Architecture Specification

**Version:** 1.0.0  
**Target Audience:** Lead Engineers, Backend Engineers, AI/ML Engineers  
**Context Reference:** [AGENTS.md](file:///d:/nexus-ai-portfolio/AGENTS.md)  
**Companion Artifacts:** [types.ts](file:///d:/nexus-ai-portfolio/types.ts), [schema.sql](file:///d:/nexus-ai-portfolio/schema.sql)

---

## 1. Executive Summary & System Overview

This document specifies the software architecture for an enterprise-grade multi-agent research system. The system ingests high-level research prompts, autonomously searches for authoritative sources, cross-verifies claims across independent references, resolves evidence gaps via targeted feedback loops, and streams a fully cited, structured report to the frontend.

### Primary Agent Roles

1. **Source Agent (`source_agent`)**:
   - Deconstructs research queries into multi-vector search queries.
   - Queries web search engines (e.g. Tavily / Exa / SerpAPI) and academic APIs.
   - Filters and ranks sources based on domain authority (0.0–1.0), relevance, freshness, and content quality.
2. **Fact Checker Agent (`fact_checker`)**:
   - Extracts atomic claim statements from candidate text snippets.
   - Cross-references claims against all gathered primary/secondary sources.
   - Computes confidence scores ($0.0 - 1.0$) and categorizes verification status (`verified_true`, `partially_verified`, `contradictory`, `insufficient_evidence`).
   - Identifies evidence gaps and generates targeted re-search queries if confidence is low.
3. **Synthesizer Agent (`synthesizer`)**:
   - Aggregates verified claims and primary sources into a cohesive Markdown document.
   - Generates an executive summary, key findings bullet points, a claim verification matrix, and inline footnote citations (`[1]`, `[2]`).

---

## 2. Parallel Architectural Exploration

We evaluated two core architectural patterns for agent interaction:

### Approach 1: Strict Sequential Pipeline (Linear DAG)
```mermaid
graph LR
    A[User Request] --> B[Source Agent]
    B -->|Ranked Sources| C[Fact Checker]
    C -->|Verified Claims| D[Synthesizer]
    D -->|Final Report| E[Client Output]
```

- **Execution Flow**: Deterministic single-pass execution ($1 \rightarrow 2 \rightarrow 3$).
- **State Model**: Input payload maps linearly to output payload without back-edges.
- **Latency Profile**: $15 \text{ to } 30 \text{ seconds}$ (predictable).

### Approach 2: Sequential Pipeline with Feedback Loop (Cyclic Graph)
```mermaid
graph TD
    A[User Request] --> B[Source Agent]
    B -->|Sources| C[Fact Checker]
    C --> D{Evidence Quality Gate}
    D -->|Weak Evidence / Confidence < 0.70| E[Feedback Re-Search Generator]
    E -->|Targeted Queries & Missing Claims| B
    D -->|Sufficient Evidence OR Max Loop Cap| F[Synthesizer]
    F -->|Final Report| G[Client Output]
```

- **Execution Flow**: Iterative feedback pipeline with conditional re-entry into `source_agent`.
- **State Model**: Shared Ephemeral Blackboard state holding accumulated sources and claim history across iterations.
- **Latency Profile**: $35 \text{ to } 180 \text{ seconds}$ (variable based on convergence).

---

## 3. Subagent Evaluation Synthesis

### A. Critic Agent Findings (Reliability & Latency)

| Metric / Dimension | Approach 1: Sequential DAG | Approach 2: Feedback Loop |
| :--- | :--- | :--- |
| **Hallucination Prevention** | **Moderate-Low**: Missing initial search context forces Synthesizer to fill gaps via parametric model memory. | **High**: Fact Checker acts as a strict quality gate. Weak claims trigger targeted ground-truth retrieval. |
| **Source Depth & Coverage** | **Static**: Limited to initial query decomposition. Misses sub-entities discovered in secondary reading. | **Dynamic**: Discovers primary dataset references, specs, or citations revealed in preliminary pass. |
| **Handling Conflicts** | Passive. Documents contradictions without attempting resolution. | Active. Generates targeted query vectors to resolve contradictory secondary summaries. |
| **Time-To-First-Token (TTFT)** | Fast, deterministic TTFT (~15s). | Variable TTFT (~35-55s worst-case) due to multi-pass round trips. |
| **Primary Vulnerability** | Garbage In, Garbage Out (GIGO) cascade. | Infinite re-search loops, token context bloat, and claim flapping (oscillation). |

### B. Tester Agent Findings (Rate Limits & API Feasibility)

| Resource / Quota | Approach 1 (Single Pass) | Approach 2 (Worst-Case 2 Feedback Loops) |
| :--- | :--- | :--- |
| **Total LLM Calls** | 12 API calls | 23 API calls |
| **Search API Calls** | 12 calls | 24 calls |
| **Total Token Usage** | ~57,500 Tokens | ~116,600 Tokens |
| **Est. Cost per Query** | **$0.34 – $0.41** | **$0.68 – $0.82** |
| **Unthrottled Burst TPM** | 57.5k tokens/min (Passable for Tier 2) | **116.6k tokens/min** (Breaches OpenAI Tier 1/2 quotas) |
| **Unthrottled Parallel RPS** | 40 parallel RPS across 5 concurrent sessions | **80 parallel RPS** (Triggers HTTP 429 Rate Limit) |

---

## 4. Recommended Architecture: Bounded Blackboard Feedback Loop

We recommend **Approach 2 (Sequential with Feedback Loop)**, enhanced with a **Decoupled Blackboard Pattern and Circuit Breaker Safeguards**.

### Architectural Guardrails

1. **Strict Loop Invariant ($N_{\max} \le 2$)**: Maximum 2 feedback loops (3 execution passes total).
2. **Delta-Confidence Convergence Gate**: Stop re-searching if confidence improvement between iterations $\Delta \text{Score} < 0.10$ or net new evidence is under $15\%$.
3. **Decoupled Blackboard Pattern**: Do NOT concatenate historical agent conversation messages. Store state in a central PostgreSQL/Redis registry (`research_sources` & `research_claims`). Pass ONLY missing claim deltas to `source_agent`.
4. **Bounded Parallel Concurrency (`p-limit`)**: Throttle claim verification parallelism to **maximum 3 concurrent LLM requests** (`pLimit(3)`).
5. **24-Hour Query Hash Caching**: Store search API results keyed by `SHA256(query_string)` in Supabase to eliminate 35–45% of duplicate search calls.
6. **Tiered Model Offloading**:
   - Use lightweight/fast models (`gpt-4o-mini` / `claude-3-5-haiku`) for query expansion and claim extraction.
   - Use high-reasoning models (`gpt-4o` / `claude-3-5-sonnet`) exclusively for fact verification and final synthesis.

---

## 5. System Execution Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend (React/Next.js)
    participant Route as SSE API Route (/api/research/stream)
    participant DB as Supabase PostgreSQL
    participant SA as Source Agent
    participant FC as Fact Checker Agent
    participant SY as Synthesizer Agent
    participant Ext as Search & LLM APIs

    UI->>Route: POST /api/research/stream { query, approach: 'sequential_feedback_loop' }
    Route->>DB: INSERT INTO research_sessions (status: 'sourcing')
    Route-->>UI: SSE: session_status { status: 'sourcing', iteration: 1 }

    rect rgb(240, 248, 255)
        Note over SA: Pass 1: Source Discovery
        Route->>SA: execute(query, iteration: 1)
        SA->>Ext: Search API (Multi-query fanout)
        Ext-->>SA: Search Results (HTML/JSON)
        SA->>DB: INSERT INTO research_sources
        SA-->>Route: SourceAgentOutput
        Route-->>UI: SSE: source_discovered (batch)
    end

    rect rgb(255, 245, 238)
        Note over FC: Pass 1: Fact Verification & Gap Detection
        Route->>FC: execute(sources, iteration: 1)
        FC->>Ext: Parallel LLM Fact Verification (p-limit: 3)
        Ext-->>FC: Claim Verification Results
        FC->>DB: INSERT INTO research_claims
        FC-->>Route: FactCheckerOutput (overall_confidence: 0.58, needs_feedback: true)
        Route-->>UI: SSE: claim_verified (batch)
        Route-->>UI: SSE: feedback_triggered { iteration: 1, weak_claims: 2 }
    end

    rect rgb(240, 255, 240)
        Note over SA,FC: Pass 2: Bounded Feedback Re-Search Loop
        Route->>SA: execute(targeted_queries, iteration: 2)
        SA->>Ext: Search API (Targeted queries)
        SA->>DB: INSERT INTO research_sources (iteration: 2)
        Route->>FC: execute(new_sources, iteration: 2)
        FC->>Ext: Re-verify weak claims
        FC->>DB: UPDATE research_claims (confidence: 0.88)
        FC-->>Route: FactCheckerOutput (overall_confidence: 0.88, needs_feedback: false)
    end

    rect rgb(255, 250, 205)
        Note over SY: Final Synthesis
        Route->>SY: execute(verified_claims, sources)
        SY->>Ext: LLM Report Generation Stream
        SY-->>Route: FinalReport
        Route->>DB: UPDATE research_sessions (status: 'completed', final_report)
        Route-->>UI: SSE: report_chunk (streamed tokens)
        Route-->>UI: SSE: session_complete { metrics, final_report }
    end
```

---

## 6. Server-Sent Events (SSE) Live Streaming Protocol

The API streams progress updates over standard HTTP SSE (`text/event-stream`).

### Event Payload Schema Summary

1. `session_status`: Emitted when the session transitions between macro phases (`sourcing`, `fact_checking`, `feedback_loop`, `synthesizing`).
2. `agent_step`: Emitted when individual sub-steps start or complete (e.g. `query_expansion`, `claim_extraction`).
3. `source_discovered`: Emitted whenever new authoritative sources are retrieved and ranked.
4. `claim_verified`: Emitted as individual claims receive verification scores.
5. `feedback_triggered`: Emitted when the Fact Checker identifies low confidence and triggers targeted re-search.
6. `report_chunk`: Emitted during final markdown streaming.
7. `session_complete`: Final event delivering overall session metrics and structured report object.
8. `session_error`: Emitted on fatal error, supplying error code and recoverability flags.

### Frontend Consumer Example (Next.js / TypeScript)

```typescript
import { SSEEvent } from './types';

export function subscribeToResearchSession(
  sessionId: string,
  onEvent: (event: SSEEvent) => void,
  onError: (err: Event) => void
) {
  const eventSource = new EventSource(`/api/research/stream?sessionId=${sessionId}`);

  const eventTypes: SSEEvent['event'][] = [
    'session_status',
    'agent_step',
    'source_discovered',
    'claim_verified',
    'feedback_triggered',
    'report_chunk',
    'session_complete',
    'session_error',
  ];

  eventTypes.forEach((eventType) => {
    eventSource.addEventListener(eventType, (e: MessageEvent) => {
      const parsedData = JSON.parse(e.data);
      onEvent({ event: eventType, ...parsedData } as SSEEvent);
    });
  });

  eventSource.onerror = (err) => {
    onError(err);
    eventSource.close();
  };

  return () => eventSource.close();
}
```

---

## 7. Database Persistence & Supabase Architecture

The database persistence layer is defined in [`schema.sql`](file:///d:/nexus-ai-portfolio/schema.sql).

### Key Entity Relationships

- `research_sessions` (1) $\rightarrow$ ($\infty$) `research_sources`
- `research_sessions` (1) $\rightarrow$ ($\infty$) `research_claims`
- `research_sessions` (1) $\rightarrow$ ($\infty$) `agent_execution_logs`
- `research_claims.source_ids` $\rightarrow$ `UUID[]` foreign array mapping claims to supporting `research_sources.id`.

### Realtime Synchronization

Supabase Realtime PostgreSQL Broadcast is enabled on `research_sessions`, `research_sources`, and `research_claims`. This allows multi-device state sync and background worker state observation.

---

## 8. Resilience, Rate Limiting & Error Recovery

### A. Exponential Backoff with Full Jitter
All external API requests (LLM & Search) MUST be wrapped in a retry handler:
$$t_{\text{wait}} = \min\left(t_{\text{max}}, 2^{\text{attempt}} \times t_{\text{base}} + \text{random}(0, 0.5 \times t_{\text{wait}})\right)$$
- $t_{\text{base}} = 1.0 \text{ sec}$, $t_{\text{max}} = 32.0 \text{ sec}$.
- Honor `Retry-After` HTTP headers when returned by 429 status codes.

### B. Circuit Breaker Specification
- **Window Size**: 20 requests.
- **Trip Condition**: Failure rate $> 30\%$ within 60 seconds.
- **States**: `CLOSED` (Normal), `OPEN` (Fail immediately, return cached/fallback data), `HALF-OPEN` (Allow 1 trial request after 30s cooldown).

---

## 9. Implementation Checklist for Engineers

- [ ] **Step 1**: Import [`schema.sql`](file:///d:/nexus-ai-portfolio/schema.sql) into Supabase project via SQL Editor or CLI migration (`supabase migration up`).
- [ ] **Step 2**: Copy [`types.ts`](file:///d:/nexus-ai-portfolio/types.ts) into the core library path (e.g. `lib/types/research.ts`).
- [ ] **Step 3**: Implement `SourceAgent` class with multi-vector search expansion and Tavily/Google Search API adapter.
- [ ] **Step 4**: Implement `FactCheckerAgent` with `p-limit(3)` concurrency throttler and structured Pydantic/Zod claim extraction.
- [ ] **Step 5**: Implement `SynthesizerAgent` with streaming Markdown response support.
- [ ] **Step 6**: Build the Next.js Route Handler `/api/research/stream/route.ts` utilizing `ReadableStream` and `TextEncoder` for SSE push updates.
- [ ] **Step 7**: Set up Supabase service role client for backend agent execution and client RLS policies for UI consumption.
