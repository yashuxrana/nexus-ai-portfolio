"use client";

import { useState, useRef, useEffect } from "react";
import type {
  SSEEvent,
  SessionStatus,
  ClaimVerificationStatus,
  SessionMetrics,
  FinalReport,
} from "@/types";

interface SourceEntry {
  url: string;
  title: string;
  domain: string;
  domain_authority: number;
  relevance_score: number;
  iteration: number;
}

interface ClaimEntry {
  id: string;
  statement: string;
  status: ClaimVerificationStatus;
  confidence_score: number;
  verification_reason: string;
  source_urls: string[];
  iteration: number;
}

interface FeedbackLog {
  iteration: number;
  reason: string;
  weak_claims_count: number;
  targeted_queries: string[];
}

const PRESET_QUERIES = [
  "Impact of Quantum Computing on Post-Quantum Cryptography Standards",
  "Solid State Battery Breakthroughs and Commercialization Timeline 2026",
  "Multi-Agent AI Systems vs Monolithic LLMs for Automated Research",
];

export default function NexusResearchPage() {
  const [query, setQuery] = useState("");
  const [isResearching, setIsResearching] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);

  // Pipeline State
  const [status, setStatus] = useState<SessionStatus | "idle">("idle");
  const [statusMessage, setStatusMessage] = useState("Ready for research query.");
  const [iteration, setIteration] = useState(1);
  const [progressPercent, setProgressPercent] = useState(0);
  const [activeStep, setActiveStep] = useState<string>("");

  // Accumulated Data
  const [sources, setSources] = useState<SourceEntry[]>([]);
  const [claims, setClaims] = useState<ClaimEntry[]>([]);
  const [feedbackLogs, setFeedbackLogs] = useState<FeedbackLog[]>([]);
  const [reportMarkdown, setReportMarkdown] = useState("");
  const [finalReport, setFinalReport] = useState<FinalReport | null>(null);
  const [metrics, setMetrics] = useState<SessionMetrics | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Tabs for evidence column
  const [activeTab, setActiveTab] = useState<"sources" | "claims" | "feedback">("sources");

  const reportEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll streamed report markdown
  useEffect(() => {
    if (isResearching && reportEndRef.current) {
      reportEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [reportMarkdown, isResearching]);

  const handleStartResearch = async (searchQuery: string) => {
    if (!searchQuery.trim() || isResearching) return;

    // Reset state for new run
    setIsResearching(true);
    setQuery(searchQuery);
    setSessionId(null);
    setStatus("sourcing");
    setStatusMessage("Initializing agent pipeline...");
    setIteration(1);
    setProgressPercent(5);
    setActiveStep("source_discovery");
    setSources([]);
    setClaims([]);
    setFeedbackLogs([]);
    setReportMarkdown("");
    setFinalReport(null);
    setMetrics(null);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/research/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: searchQuery.trim() }),
      });

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errorData.error || `HTTP ${response.status}: Failed to launch research.`);
      }

      if (!response.body) {
        throw new Error("ReadableStream not supported by response.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || ""; // keep incomplete tail

        for (const part of parts) {
          if (!part.trim()) continue;

          let eventName = "";
          let dataStr = "";

          const lines = part.split("\n");
          for (const line of lines) {
            if (line.startsWith("event: ")) {
              eventName = line.slice(7).trim();
            } else if (line.startsWith("data: ")) {
              dataStr = line.slice(6).trim();
            }
          }

          if (eventName && dataStr) {
            try {
              const parsed = JSON.parse(dataStr) as {
                session_id?: string;
                data?: Record<string, unknown>;
              };

              if (parsed.session_id && !sessionId) {
                setSessionId(parsed.session_id);
              }

              handleSSEEvent(eventName as SSEEvent["event"], parsed.data || {});
            } catch (e) {
              console.error("Error parsing SSE event chunk:", e);
            }
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "An unexpected error occurred.";
      setErrorMessage(msg);
      setStatus("failed");
      setStatusMessage(`Failed: ${msg}`);
    } finally {
      setIsResearching(false);
    }
  };

  const handleSSEEvent = (eventName: SSEEvent["event"], data: any) => {
    switch (eventName) {
      case "session_status":
        if (data.status) setStatus(data.status);
        if (data.iteration) setIteration(data.iteration);
        if (data.message) setStatusMessage(data.message);
        break;

      case "agent_step":
        if (data.progress_percentage) setProgressPercent(data.progress_percentage);
        if (data.step_name) setActiveStep(data.step_name);
        break;

      case "source_discovered":
        if (data.source) {
          setSources((prev) => {
            const exists = prev.some((s) => s.url === data.source.url);
            if (exists) return prev;
            return [
              ...prev,
              {
                url: data.source.url,
                title: data.source.title,
                domain: data.source.domain,
                domain_authority: data.source.domain_authority ?? 0.7,
                relevance_score: data.source.relevance_score ?? 0.8,
                iteration: data.iteration || 1,
              },
            ];
          });
        }
        break;

      case "claim_verified":
        if (data.claim) {
          setClaims((prev) => {
            const index = prev.findIndex((c) => c.statement === data.claim.statement);
            if (index >= 0) {
              const updated = [...prev];
              updated[index] = {
                ...data.claim,
                iteration: data.iteration || 1,
              };
              return updated;
            }
            return [
              ...prev,
              {
                ...data.claim,
                iteration: data.iteration || 1,
              },
            ];
          });
        }
        break;

      case "feedback_triggered":
        setFeedbackLogs((prev) => [
          ...prev,
          {
            iteration: data.iteration,
            reason: data.reason,
            weak_claims_count: data.weak_claims_count,
            targeted_queries: data.targeted_queries || [],
          },
        ]);
        setActiveTab("feedback");
        break;

      case "report_chunk":
        if (data.chunk) {
          setReportMarkdown((prev) => prev + data.chunk);
        }
        break;

      case "session_complete":
        setStatus("completed");
        setStatusMessage("Research session completed successfully.");
        setProgressPercent(100);
        if (data.final_report) setFinalReport(data.final_report);
        if (data.metrics) setMetrics(data.metrics);
        break;

      case "session_error":
        setStatus("failed");
        setErrorMessage(data.error_message || "Agent workflow execution failed.");
        setStatusMessage(`Error: ${data.error_message || "Agent execution failed."}`);
        break;

      default:
        break;
    }
  };

  const getStatusBadgeColor = (s: SessionStatus | "idle") => {
    switch (s) {
      case "sourcing":
        return "bg-cyan-500/20 text-cyan-400 border-cyan-500/40 animate-pulse";
      case "fact_checking":
        return "bg-blue-500/20 text-blue-400 border-blue-500/40 animate-pulse";
      case "feedback_loop":
        return "bg-amber-500/20 text-amber-400 border-amber-500/40 animate-pulse";
      case "synthesizing":
        return "bg-purple-500/20 text-purple-400 border-purple-500/40 animate-pulse";
      case "completed":
        return "bg-emerald-500/20 text-emerald-400 border-emerald-500/40";
      case "failed":
        return "bg-rose-500/20 text-rose-400 border-rose-500/40";
      default:
        return "bg-slate-800 text-slate-400 border-slate-700";
    }
  };

  const getClaimBadgeColor = (claimStatus: ClaimVerificationStatus) => {
    switch (claimStatus) {
      case "verified_true":
        return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
      case "partially_verified":
        return "bg-cyan-500/15 text-cyan-400 border-cyan-500/30";
      case "contradictory":
        return "bg-rose-500/15 text-rose-400 border-rose-500/30";
      case "insufficient_evidence":
        return "bg-amber-500/15 text-amber-400 border-amber-500/30";
      default:
        return "bg-slate-800 text-slate-400 border-slate-700";
    }
  };

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 font-sans selection:bg-cyan-500/30 selection:text-cyan-200 pb-16">
      {/* Background Subtle Ambient Glow */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute -top-40 -left-40 w-96 h-96 bg-cyan-500/10 rounded-full blur-3xl"></div>
        <div className="absolute top-1/3 -right-40 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl"></div>
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        {/* Top Header */}
        <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-8 border-b border-cyan-500/20">
          <div>
            <div className="flex items-center gap-3">
              <div className="h-3 w-3 rounded-full bg-cyan-400 animate-ping" />
              <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2">
                <span className="bg-gradient-to-r from-cyan-400 to-blue-500 bg-clip-text text-transparent">
                  NEXUS
                </span>{" "}
                AI Research Agent
              </h1>
              <span className="text-xs px-2.5 py-0.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 font-mono">
                Milestone 1
              </span>
            </div>
            <p className="text-sm text-slate-400 mt-1">
              Autonomous multi-agent research pipeline: Source Discovery → Fact Checking ⇄ Feedback Loop → Synthesis
            </p>
          </div>

          {/* Session Status Pill */}
          <div className="flex items-center gap-3">
            <span
              className={`text-xs px-3 py-1.5 rounded-full border font-mono font-medium uppercase tracking-wider ${getStatusBadgeColor(
                status
              )}`}
            >
              {status === "idle" ? "READY" : status.replace("_", " ")}
            </span>
            {sessionId && (
              <span className="text-xs text-slate-500 font-mono hidden lg:inline">
                ID: {sessionId.slice(0, 8)}...
              </span>
            )}
          </div>
        </header>

        {/* Search Query Input Section */}
        <section className="mt-8">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleStartResearch(query);
            }}
            className="space-y-4"
          >
            <div className="relative glass-panel-glow rounded-2xl p-2 transition-all duration-300">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    disabled={isResearching}
                    placeholder="Ask any complex research question (e.g. Impact of Quantum Computing on Cryptography)..."
                    className="w-full bg-transparent px-4 py-3.5 text-slate-100 placeholder-slate-500 focus:outline-none text-base disabled:opacity-50"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isResearching || !query.trim()}
                  className="px-8 py-3.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-semibold transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(6,182,212,0.35)] shrink-0"
                >
                  {isResearching ? (
                    <>
                      <svg className="animate-spin h-5 w-5 text-slate-950" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                      </svg>
                      <span>Researching...</span>
                    </>
                  ) : (
                    <>
                      <span>Start Research</span>
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                      </svg>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Quick Preset Buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs text-slate-400 mr-1 font-mono">Presets:</span>
              {PRESET_QUERIES.map((preset, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={isResearching}
                  onClick={() => {
                    setQuery(preset);
                    handleStartResearch(preset);
                  }}
                  className="text-xs px-3 py-1.5 rounded-lg glass-panel hover:border-cyan-500/40 text-slate-300 hover:text-cyan-300 transition-all duration-150 disabled:opacity-40"
                >
                  {preset}
                </button>
              ))}
            </div>
          </form>
        </section>

        {/* Live Agent Pipeline Progress Bar */}
        {(isResearching || status !== "idle") && (
          <section className="mt-8 glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-200">Execution Pipeline</span>
                {iteration > 1 && (
                  <span className="text-xs px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono">
                    Feedback Iteration #{iteration}
                  </span>
                )}
              </div>
              <span className="text-xs font-mono text-cyan-400">{statusMessage}</span>
            </div>

            {/* Stage Indicator Pills */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono">
              <div
                className={`p-2.5 rounded-xl border flex items-center gap-2 ${
                  status === "sourcing"
                    ? "bg-cyan-500/20 border-cyan-500/60 text-cyan-300"
                    : sources.length > 0
                    ? "bg-slate-900/80 border-slate-700 text-slate-300"
                    : "bg-slate-900/30 border-slate-800 text-slate-600"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-cyan-400" />
                <span>1. Source Agent ({sources.length})</span>
              </div>

              <div
                className={`p-2.5 rounded-xl border flex items-center gap-2 ${
                  status === "fact_checking"
                    ? "bg-blue-500/20 border-blue-500/60 text-blue-300"
                    : claims.length > 0
                    ? "bg-slate-900/80 border-slate-700 text-slate-300"
                    : "bg-slate-900/30 border-slate-800 text-slate-600"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-blue-400" />
                <span>2. Fact Checker ({claims.length})</span>
              </div>

              <div
                className={`p-2.5 rounded-xl border flex items-center gap-2 ${
                  status === "feedback_loop"
                    ? "bg-amber-500/20 border-amber-500/60 text-amber-300"
                    : feedbackLogs.length > 0
                    ? "bg-slate-900/80 border-slate-700 text-slate-300"
                    : "bg-slate-900/30 border-slate-800 text-slate-600"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                <span>3. Feedback Loop ({feedbackLogs.length})</span>
              </div>

              <div
                className={`p-2.5 rounded-xl border flex items-center gap-2 ${
                  status === "synthesizing" || status === "completed"
                    ? "bg-purple-500/20 border-purple-500/60 text-purple-300"
                    : "bg-slate-900/30 border-slate-800 text-slate-600"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-purple-400" />
                <span>4. Synthesizer</span>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="w-full bg-slate-950 rounded-full h-2 overflow-hidden p-0.5 border border-slate-800">
              <div
                className="bg-gradient-to-r from-cyan-500 via-blue-500 to-purple-500 h-full rounded-full transition-all duration-500 shadow-[0_0_12px_rgba(6,182,212,0.6)]"
                style={{ width: `${Math.max(5, progressPercent)}%` }}
              />
            </div>
          </section>
        )}

        {/* Error Banner */}
        {errorMessage && (
          <div className="mt-6 p-4 rounded-xl glass-panel border-rose-500/40 bg-rose-500/10 text-rose-300 text-sm flex items-start gap-3">
            <svg className="w-5 h-5 text-rose-400 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div>
              <p className="font-semibold text-rose-200">Execution Error</p>
              <p className="mt-0.5 text-xs text-rose-300/80 font-mono">{errorMessage}</p>
            </div>
          </div>
        )}

        {/* Main 2-Column Dashboard Grid */}
        <main className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Discovered Evidence & Knowledge Base (5 Cols) */}
          <div className="lg:col-span-5 space-y-6">
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              {/* Tabs Header */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setActiveTab("sources")}
                    className={`text-xs font-mono px-3 py-1.5 rounded-lg transition-all ${
                      activeTab === "sources"
                        ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Sources ({sources.length})
                  </button>
                  <button
                    onClick={() => setActiveTab("claims")}
                    className={`text-xs font-mono px-3 py-1.5 rounded-lg transition-all ${
                      activeTab === "claims"
                        ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Claims ({claims.length})
                  </button>
                  {feedbackLogs.length > 0 && (
                    <button
                      onClick={() => setActiveTab("feedback")}
                      className={`text-xs font-mono px-3 py-1.5 rounded-lg transition-all ${
                        activeTab === "feedback"
                          ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Feedback ({feedbackLogs.length})
                    </button>
                  )}
                </div>
                <span className="text-[10px] text-slate-500 font-mono">Live Stream</span>
              </div>

              {/* Tab Content: Sources */}
              {activeTab === "sources" && (
                <div className="space-y-3 max-h-[550px] overflow-y-auto pr-1">
                  {sources.length === 0 ? (
                    <div className="text-center py-12 text-slate-500 text-xs font-mono">
                      No sources discovered yet. Enter a research query above.
                    </div>
                  ) : (
                    sources.map((src, i) => (
                      <div
                        key={i}
                        className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 hover:border-cyan-500/30 transition-all text-xs space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-slate-200 hover:text-cyan-300 line-clamp-1 flex-1"
                          >
                            {src.title || src.url}
                          </a>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-400 font-mono shrink-0">
                            {src.domain}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                          <div className="flex items-center gap-2">
                            <span>Authority:</span>
                            <div className="w-16 bg-slate-800 rounded-full h-1.5 overflow-hidden">
                              <div
                                className="bg-cyan-400 h-full rounded-full"
                                style={{ width: `${Math.round((src.domain_authority || 0.7) * 100)}%` }}
                              />
                            </div>
                            <span className="font-mono text-cyan-300">
                              {Math.round((src.domain_authority || 0.7) * 100)}%
                            </span>
                          </div>
                          {src.iteration > 1 && (
                            <span className="text-[10px] text-amber-400 font-mono">
                              Pass #{src.iteration}
                            </span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Tab Content: Claims */}
              {activeTab === "claims" && (
                <div className="space-y-3 max-h-[550px] overflow-y-auto pr-1">
                  {claims.length === 0 ? (
                    <div className="text-center py-12 text-slate-500 text-xs font-mono">
                      No claims extracted or verified yet.
                    </div>
                  ) : (
                    claims.map((claim, i) => (
                      <div
                        key={i}
                        className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded border font-mono font-medium uppercase shrink-0 ${getClaimBadgeColor(
                              claim.status
                            )}`}
                          >
                            {claim.status.replace("_", " ")}
                          </span>
                          <span className="text-[11px] font-mono text-cyan-400">
                            {Math.round(claim.confidence_score * 100)}% Conf
                          </span>
                        </div>
                        <p className="text-slate-200 text-xs leading-relaxed">
                          "{claim.statement}"
                        </p>
                        {claim.verification_reason && (
                          <p className="text-[11px] text-slate-400 bg-slate-950/60 p-2 rounded-lg font-mono leading-normal">
                            {claim.verification_reason}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Tab Content: Feedback Logs */}
              {activeTab === "feedback" && (
                <div className="space-y-3 max-h-[550px] overflow-y-auto pr-1">
                  {feedbackLogs.map((fb, i) => (
                    <div
                      key={i}
                      className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between font-mono text-amber-300 text-[11px]">
                        <span>Feedback Loop Iteration #{fb.iteration}</span>
                        <span>{fb.weak_claims_count} Weak Claims</span>
                      </div>
                      <p className="text-slate-300 text-xs">{fb.reason}</p>
                      {fb.targeted_queries.length > 0 && (
                        <div className="space-y-1 pt-1">
                          <span className="text-[10px] text-slate-400 font-mono">Targeted Search Queries:</span>
                          {fb.targeted_queries.map((tq, qIdx) => (
                            <div key={qIdx} className="text-[11px] font-mono bg-slate-950/80 text-amber-200 px-2 py-1 rounded border border-amber-500/20">
                              🔍 {tq}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Streaming Report (7 Cols) */}
          <div className="lg:col-span-7 space-y-6">
            <div className="glass-panel rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-cyan-400 animate-ping" />
                  <h2 className="text-sm font-semibold text-slate-200 font-mono uppercase tracking-wider">
                    Synthesized Research Report
                  </h2>
                </div>
                {reportMarkdown && (
                  <button
                    onClick={() => navigator.clipboard.writeText(reportMarkdown)}
                    className="text-xs px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-mono transition-all"
                  >
                    Copy Markdown
                  </button>
                )}
              </div>

              {/* Monospace Stream Area */}
              <div className="bg-slate-950/90 rounded-xl p-5 border border-slate-800/80 min-h-[450px] max-h-[650px] overflow-y-auto font-mono text-xs text-slate-300 leading-relaxed whitespace-pre-wrap selection:bg-cyan-500/40">
                {!reportMarkdown && !finalReport ? (
                  <div className="h-full flex flex-col items-center justify-center py-20 text-slate-600 text-center space-y-3">
                    <svg className="w-10 h-10 opacity-30 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                    </svg>
                    <p className="font-mono">Final synthesized report markdown will stream here in real time...</p>
                  </div>
                ) : (
                  <div>
                    {reportMarkdown}
                    {isResearching && <span className="inline-block w-2 h-4 bg-cyan-400 ml-1 animate-pulse" />}
                    <div ref={reportEndRef} />
                  </div>
                )}
              </div>

              {/* Session Metrics Footer */}
              {metrics && (
                <div className="pt-4 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                  <div className="p-2.5 rounded-lg bg-slate-900/40 border border-slate-800">
                    <span className="text-[10px] text-slate-500 block">Execution Time</span>
                    <span className="text-cyan-300 font-semibold">{(metrics.execution_time_ms / 1000).toFixed(1)}s</span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900/40 border border-slate-800">
                    <span className="text-[10px] text-slate-500 block">Total Sources</span>
                    <span className="text-cyan-300 font-semibold">{metrics.total_sources_found}</span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900/40 border border-slate-800">
                    <span className="text-[10px] text-slate-500 block">Verified Claims</span>
                    <span className="text-emerald-400 font-semibold">{metrics.verified_claims_count} / {metrics.total_claims_extracted}</span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900/40 border border-slate-800">
                    <span className="text-[10px] text-slate-500 block">Feedback Passes</span>
                    <span className="text-amber-300 font-semibold">{metrics.iteration_count}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
