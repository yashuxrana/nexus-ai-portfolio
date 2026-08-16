/**
 * Multi-Agent Research System - Core TypeScript Definitions
 * 
 * Defines agent payload contracts, persistence entities, execution states,
 * feedback loop contracts, and SSE event streaming interfaces.
 */

// ==========================================
// 1. DOMAIN PERSISTENCE ENTITIES (Supabase)
// ==========================================

export type ResearchApproach = 'sequential_pipeline' | 'sequential_feedback_loop';

export type SessionStatus =
  | 'pending'
  | 'sourcing'
  | 'fact_checking'
  | 'feedback_loop'
  | 'synthesizing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ClaimVerificationStatus =
  | 'unverified'
  | 'verified_true'
  | 'verified_false'
  | 'partially_verified'
  | 'insufficient_evidence'
  | 'contradictory';

export type AgentRole = 'source_agent' | 'fact_checker' | 'synthesizer' | 'router';

export interface SystemConfig {
  max_iterations: number;           // Hard cap on feedback loops (default: 2)
  concurrency_limit: number;        // Max parallel claim verification requests (default: 3)
  min_confidence_threshold: number; // Threshold below which claims trigger feedback (default: 0.70)
  token_budget_cap: number;         // Max tokens allowed per session (default: 120,000)
  timeout_ms: number;               // Global session timeout (default: 180,000 ms)
  enable_tiered_models: boolean;   // Use fast models for claim extraction (default: true)
}

export interface SessionMetrics {
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost_usd: number;
  execution_time_ms: number;
  iteration_count: number;
  total_sources_found: number;
  total_claims_extracted: number;
  verified_claims_count: number;
  unverified_claims_count: number;
}

export interface ResearchSession {
  id: string;
  user_id?: string;
  query: string;
  approach: ResearchApproach;
  status: SessionStatus;
  config: SystemConfig;
  metrics: SessionMetrics;
  final_report?: FinalReport;
  error_message?: string;
  created_at: string;
  updated_at: string;
}

export interface ResearchSource {
  id: string;
  session_id: string;
  url: string;
  title: string;
  domain: string;
  domain_authority: number; // 0.0 to 1.0
  relevance_score: number;  // 0.0 to 1.0
  snippet: string;
  iteration: number;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface ResearchClaim {
  id: string;
  session_id: string;
  statement: string;
  status: ClaimVerificationStatus;
  confidence_score: number; // 0.0 to 1.0
  verification_reason: string;
  source_ids: string[];     // FK list to ResearchSource
  iteration: number;
  feedback_query?: string;  // Specific query generated if evidence was weak
  created_at: string;
}

export interface AgentExecutionLog {
  id: string;
  session_id: string;
  agent_role: AgentRole;
  step_name: string;
  iteration: number;
  tokens_input: number;
  tokens_output: number;
  latency_ms: number;
  status: 'success' | 'warning' | 'error';
  error_message?: string;
  payload_summary?: Record<string, unknown>;
  created_at: string;
}

export interface FinalReport {
  title: string;
  executive_summary: string;
  key_findings: string[];
  claim_matrix: Array<{
    claim: string;
    status: ClaimVerificationStatus;
    confidence: number;
    supporting_source_urls: string[];
  }>;
  detailed_analysis_markdown: string;
  citations: Array<{
    citation_id: number;
    url: string;
    title: string;
    domain: string;
  }>;
  confidence_overall: number;
}

// ==========================================
// 2. INTER-AGENT COMMUNICATION PAYLOADS
// ==========================================

// --- Source Agent ---
export interface SourceAgentInput {
  session_id: string;
  query: string;
  iteration: number;
  feedback?: FeedbackPayload;
}

export interface SourceAgentOutput {
  session_id: string;
  iteration: number;
  sources: Array<{
    url: string;
    title: string;
    domain: string;
    domain_authority: number;
    relevance_score: number;
    snippet: string;
  }>;
  query_vectors_used: string[];
  execution_time_ms: number;
}

// --- Fact Checker ---
export interface FactCheckerInput {
  session_id: string;
  query: string;
  iteration: number;
  sources: SourceAgentOutput['sources'];
  previous_claims?: ClaimItem[];
}

export interface ClaimItem {
  id: string;
  statement: string;
  status: ClaimVerificationStatus;
  confidence_score: number;
  verification_reason: string;
  source_urls: string[];
  iteration: number;
  feedback_query?: string;
}

export interface FactCheckerOutput {
  session_id: string;
  iteration: number;
  claims: ClaimItem[];
  overall_confidence: number;
  needs_feedback: boolean;
  feedback?: FeedbackPayload;
  execution_time_ms: number;
}

// --- Feedback Payload ---
export interface FeedbackPayload {
  trigger_reason: 'weak_evidence' | 'contradictory_claims' | 'missing_subtopics';
  weak_claims: Array<{
    claim_id: string;
    statement: string;
    current_confidence: number;
    targeted_search_query: string;
  }>;
  iteration: number;
  delta_confidence: number; // Confidence improvement from prior iteration
}

// --- Synthesizer ---
export interface SynthesizerInput {
  session_id: string;
  query: string;
  sources: SourceAgentOutput['sources'];
  verified_claims: ClaimItem[];
  iteration_count: number;
}

export interface SynthesizerOutput {
  session_id: string;
  report: FinalReport;
  execution_time_ms: number;
}

// ==========================================
// 3. SSE LIVE STREAMING EVENT PROTOCOL
// ==========================================

export type SSEEventType =
  | 'session_status'
  | 'agent_step'
  | 'source_discovered'
  | 'claim_verified'
  | 'feedback_triggered'
  | 'report_chunk'
  | 'session_complete'
  | 'session_error';

export interface BaseSSEEvent {
  event: SSEEventType;
  session_id: string;
  timestamp: string;
}

export interface SessionStatusEvent extends BaseSSEEvent {
  event: 'session_status';
  data: {
    status: SessionStatus;
    approach: ResearchApproach;
    iteration: number;
    message: string;
  };
}

export interface AgentStepEvent extends BaseSSEEvent {
  event: 'agent_step';
  data: {
    agent_role: AgentRole;
    step_name: string;
    status: 'started' | 'in_progress' | 'completed' | 'failed';
    progress_percentage: number;
    iteration: number;
  };
}

export interface SourceDiscoveredEvent extends BaseSSEEvent {
  event: 'source_discovered';
  data: {
    source: {
      url: string;
      title: string;
      domain: string;
      domain_authority: number;
      relevance_score: number;
    };
    total_sources_so_far: number;
    iteration: number;
  };
}

export interface ClaimVerifiedEvent extends BaseSSEEvent {
  event: 'claim_verified';
  data: {
    claim: {
      id: string;
      statement: string;
      status: ClaimVerificationStatus;
      confidence_score: number;
      verification_reason: string;
      source_urls: string[];
    };
    verified_count: number;
    total_claims: number;
    iteration: number;
  };
}

export interface FeedbackTriggeredEvent extends BaseSSEEvent {
  event: 'feedback_triggered';
  data: {
    iteration: number;
    max_iterations: number;
    reason: string;
    weak_claims_count: number;
    targeted_queries: string[];
  };
}

export interface ReportChunkEvent extends BaseSSEEvent {
  event: 'report_chunk';
  data: {
    chunk: string;
    section: 'executive_summary' | 'key_findings' | 'detailed_analysis' | 'citations';
  };
}

export interface SessionCompleteEvent extends BaseSSEEvent {
  event: 'session_complete';
  data: {
    final_report: FinalReport;
    metrics: SessionMetrics;
  };
}

export interface SessionErrorEvent extends BaseSSEEvent {
  event: 'session_error';
  data: {
    error_code: string;
    error_message: string;
    recoverable: boolean;
  };
}

export type SSEEvent =
  | SessionStatusEvent
  | AgentStepEvent
  | SourceDiscoveredEvent
  | ClaimVerifiedEvent
  | FeedbackTriggeredEvent
  | ReportChunkEvent
  | SessionCompleteEvent
  | SessionErrorEvent;
