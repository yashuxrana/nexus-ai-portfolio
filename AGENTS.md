<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# NEXUS — AI Research Agent (Milestone 1)

## Stack
Next.js 14 (App Router), TypeScript, Supabase (Postgres + Storage), 
LLM API with tool-calling, SSE for streaming agent status.

## Architecture
User query → Router → [Source Agent, Fact Checker, Synthesizer] → Report

## Conventions
- API routes in /app/api/research/*
- Agent logic in /lib/agents/*
- Types in /lib/types.ts, shared across agents
- All agent steps must emit progress events over SSE (for UI streaming)
- Save every session to Supabase `research_sessions` table

## Current phase
Milestone 1 only — no 3D, no other agents yet. Keep this agent 
fully decoupled so it can be dropped into a router later.