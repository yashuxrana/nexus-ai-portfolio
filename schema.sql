-- ============================================================================
-- Supabase Schema for Multi-Agent Research System
-- Version: 1.0.0
-- Description: Session tracking, source discovery, claim verification, 
--              agent execution logs, and RLS policies for multi-agent system.
-- ============================================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Enum Types
CREATE TYPE research_approach AS ENUM ('sequential_pipeline', 'sequential_feedback_loop');

CREATE TYPE session_status AS ENUM (
  'pending',
  'sourcing',
  'fact_checking',
  'feedback_loop',
  'synthesizing',
  'completed',
  'failed',
  'cancelled'
);

CREATE TYPE claim_verification_status AS ENUM (
  'unverified',
  'verified_true',
  'verified_false',
  'partially_verified',
  'insufficient_evidence',
  'contradictory'
);

CREATE TYPE agent_role AS ENUM (
  'source_agent',
  'fact_checker',
  'synthesizer',
  'router'
);

-- ============================================================================
-- 1. RESEARCH SESSIONS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS research_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  query TEXT NOT NULL,
  approach research_approach NOT NULL DEFAULT 'sequential_feedback_loop',
  status session_status NOT NULL DEFAULT 'pending',
  
  -- Configuration parameters (JSONB)
  config JSONB NOT NULL DEFAULT '{
    "max_iterations": 2,
    "concurrency_limit": 3,
    "min_confidence_threshold": 0.70,
    "token_budget_cap": 120000,
    "timeout_ms": 180000,
    "enable_tiered_models": true
  }'::jsonb,

  -- Real-time metrics tracking
  metrics JSONB NOT NULL DEFAULT '{
    "total_input_tokens": 0,
    "total_output_tokens": 0,
    "total_cost_usd": 0.0,
    "execution_time_ms": 0,
    "iteration_count": 0,
    "total_sources_found": 0,
    "total_claims_extracted": 0,
    "verified_claims_count": 0,
    "unverified_claims_count": 0
  }'::jsonb,

  -- Final output payload
  final_report JSONB,
  error_message TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for session queries by user and status
CREATE INDEX IF NOT EXISTS idx_research_sessions_user_id ON research_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_research_sessions_status ON research_sessions(status);
CREATE INDEX IF NOT EXISTS idx_research_sessions_created_at ON research_sessions(created_at DESC);

-- ============================================================================
-- 2. RESEARCH SOURCES TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS research_sources (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id UUID NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  domain TEXT NOT NULL,
  domain_authority NUMERIC(3,2) NOT NULL DEFAULT 0.50 CHECK (domain_authority BETWEEN 0.0 AND 1.0),
  relevance_score NUMERIC(3,2) NOT NULL DEFAULT 0.50 CHECK (relevance_score BETWEEN 0.0 AND 1.0),
  snippet TEXT NOT NULL,
  iteration INT NOT NULL DEFAULT 1 CHECK (iteration >= 1),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for source lookups by session and domain
CREATE INDEX IF NOT EXISTS idx_research_sources_session_id ON research_sources(session_id);
CREATE INDEX IF NOT EXISTS idx_research_sources_url_hash ON research_sources(session_id, MD5(url));
CREATE INDEX IF NOT EXISTS idx_research_sources_iteration ON research_sources(session_id, iteration);

-- ============================================================================
-- 3. RESEARCH CLAIMS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS research_claims (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id UUID NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  statement TEXT NOT NULL,
  status claim_verification_status NOT NULL DEFAULT 'unverified',
  confidence_score NUMERIC(3,2) NOT NULL DEFAULT 0.0 CHECK (confidence_score BETWEEN 0.0 AND 1.0),
  verification_reason TEXT NOT NULL DEFAULT '',
  source_ids UUID[] DEFAULT '{}', -- FK array referencing research_sources(id)
  iteration INT NOT NULL DEFAULT 1 CHECK (iteration >= 1),
  feedback_query TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for claim lookups and quality gates
CREATE INDEX IF NOT EXISTS idx_research_claims_session_id ON research_claims(session_id);
CREATE INDEX IF NOT EXISTS idx_research_claims_confidence ON research_claims(session_id, confidence_score);
CREATE INDEX IF NOT EXISTS idx_research_claims_status ON research_claims(session_id, status);

-- ============================================================================
-- 4. AGENT EXECUTION LOGS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS agent_execution_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id UUID NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
  agent_role agent_role NOT NULL,
  step_name TEXT NOT NULL,
  iteration INT NOT NULL DEFAULT 1,
  tokens_input INT NOT NULL DEFAULT 0,
  tokens_output INT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('success', 'warning', 'error')),
  error_message TEXT,
  payload_summary JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for log aggregation and monitoring
CREATE INDEX IF NOT EXISTS idx_agent_execution_logs_session ON agent_execution_logs(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_agent_execution_logs_role ON agent_execution_logs(agent_role);

-- ============================================================================
-- 5. AUTOMATIC UPDATED_AT TRIGGER FUNCTION
-- ============================================================================
CREATE OR REPLACE FUNCTION update_research_sessions_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_research_sessions_updated_at ON research_sessions;
CREATE TRIGGER trigger_research_sessions_updated_at
  BEFORE UPDATE ON research_sessions
  FOR EACH ROW
  EXECUTE FUNCTION update_research_sessions_updated_at();

-- ============================================================================
-- 6. ROW-LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

-- Enable RLS on all tables
ALTER TABLE research_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_execution_logs ENABLE ROW LEVEL SECURITY;

-- Sessions: Users can view their own sessions; service role can perform all operations
CREATE POLICY "Users can read own research sessions"
  ON research_sessions FOR SELECT
  USING (auth.uid() = user_id OR user_id IS NULL);

CREATE POLICY "Users can insert own research sessions"
  ON research_sessions FOR INSERT
  WITH CHECK (auth.uid() = user_id OR user_id IS NULL);

CREATE POLICY "Service role full control on sessions"
  ON research_sessions FOR ALL
  USING (auth.role() = 'service_role');

-- Sources: Readable if session readable
CREATE POLICY "Users can read sources for visible sessions"
  ON research_sources FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM research_sessions
      WHERE research_sessions.id = research_sources.session_id
        AND (research_sessions.user_id = auth.uid() OR research_sessions.user_id IS NULL)
    )
  );

CREATE POLICY "Service role full control on sources"
  ON research_sources FOR ALL
  USING (auth.role() = 'service_role');

-- Claims: Readable if session readable
CREATE POLICY "Users can read claims for visible sessions"
  ON research_claims FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM research_sessions
      WHERE research_sessions.id = research_claims.session_id
        AND (research_sessions.user_id = auth.uid() OR research_sessions.user_id IS NULL)
    )
  );

CREATE POLICY "Service role full control on claims"
  ON research_claims FOR ALL
  USING (auth.role() = 'service_role');

-- Logs: Readable if session readable
CREATE POLICY "Users can read logs for visible sessions"
  ON agent_execution_logs FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM research_sessions
      WHERE research_sessions.id = agent_execution_logs.session_id
        AND (research_sessions.user_id = auth.uid() OR research_sessions.user_id IS NULL)
    )
  );

CREATE POLICY "Service role full control on logs"
  ON agent_execution_logs FOR ALL
  USING (auth.role() = 'service_role');

-- ============================================================================
-- 7. SUPABASE REALTIME PUBLICATION SETUP
-- ============================================================================
-- Enable Realtime broadcast for live session, claim, and source updates
ALTER PUBLICATION supabase_realtime ADD TABLE research_sessions;
ALTER PUBLICATION supabase_realtime ADD TABLE research_sources;
ALTER PUBLICATION supabase_realtime ADD TABLE research_claims;
