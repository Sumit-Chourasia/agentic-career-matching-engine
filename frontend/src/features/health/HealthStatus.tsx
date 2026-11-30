import { AlertTriangle, CheckCircle2, CircleSlash, Loader2, RefreshCw, Sparkles, XCircle } from "lucide-react";

import { ApiError } from "../../api/errors";
import type { HealthResponse } from "../../api/types";
import { useHealth } from "./useHealth";

type Tone = "ok" | "warn" | "down" | "neutral";

const toneClasses: Record<Tone, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  down: "border-red-200 bg-red-50 text-red-800",
  neutral: "border-slate-200 bg-white text-slate-700",
};

interface Summary {
  tone: Tone;
  backend: string;
  detail: string | null;
}

/** Interprets the REAL /health body. Database problems and missing AI keys are different things. */
function summarize(health: HealthResponse): Summary {
  if (!health.database.ok) {
    return { tone: "down", backend: "Backend reachable, database unavailable", detail: health.database.error };
  }
  if (health.status === "degraded") {
    return { tone: "warn", backend: "Backend degraded", detail: "Vector search extension (pgvector) not available." };
  }
  return { tone: "ok", backend: "Backend online", detail: null };
}

function describeError(error: Error): string {
  if (error instanceof ApiError) {
    if (error.kind === "network" || error.kind === "timeout") return "Backend unreachable";
    if (error.status !== null) return `Backend error (HTTP ${error.status})`;
  }
  return "Backend status unknown";
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function HealthStatus({ variant = "compact" }: { variant?: "compact" | "detailed" }) {
  const { data, error, isPending, isFetching, refetch, dataUpdatedAt } = useHealth();

  if (isPending) {
    return (
      <div role="status" className={`flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${toneClasses.neutral}`}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Checking backend…</span>
      </div>
    );
  }

  // No successful check yet: the backend is unreachable or erroring.
  if (!data) {
    const err = error ?? new Error("unknown");
    return (
      <div role="alert" className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm ${toneClasses.down}`}>
        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="font-medium">{describeError(err)}</span>
        {variant === "detailed" && <span className="text-red-700">{err.message}</span>}
        {variant === "detailed" && err instanceof ApiError && err.requestId && (
          <span className="text-xs text-red-700">Reference: {err.requestId}</span>
        )}
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="ml-auto inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2 py-0.5 text-xs font-medium hover:bg-red-100 disabled:opacity-60"
        >
          <RefreshCw className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  const summary = summarize(data);
  const StatusIcon = summary.tone === "ok" ? CheckCircle2 : summary.tone === "warn" ? AlertTriangle : XCircle;
  const ai = data.llm_configured
    ? { tone: "ok" as Tone, Icon: Sparkles, label: "AI features available" }
    : { tone: "warn" as Tone, Icon: CircleSlash, label: "AI features not configured" };

  if (variant === "compact") {
    return (
      <div className="flex flex-wrap items-center gap-2" role="status" aria-label="Backend status">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${toneClasses[summary.tone]}`}>
          <StatusIcon className="h-3.5 w-3.5" aria-hidden="true" />
          {summary.backend}
        </span>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${toneClasses[ai.tone]}`}>
          <ai.Icon className="h-3.5 w-3.5" aria-hidden="true" />
          {ai.label}
        </span>
        {error && <span className="text-xs text-red-700">Last check failed</span>}
      </div>
    );
  }

  return (
    <section aria-label="Backend status" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-base font-semibold text-slate-900">System status</h2>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          Refresh
        </button>
      </div>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className={`rounded-lg border p-3 ${toneClasses[summary.tone]}`}>
          <dt className="flex items-center gap-1.5 text-sm font-medium">
            <StatusIcon className="h-4 w-4" aria-hidden="true" /> {summary.backend}
          </dt>
          <dd className="mt-1 text-xs">
            {summary.detail ??
              `Database OK · ${data.database.jobs ?? 0} jobs indexed · ${data.database.latency_ms} ms`}
          </dd>
        </div>
        <div className={`rounded-lg border p-3 ${toneClasses[ai.tone]}`}>
          <dt className="flex items-center gap-1.5 text-sm font-medium">
            <ai.Icon className="h-4 w-4" aria-hidden="true" /> {ai.label}
          </dt>
          <dd className="mt-1 text-xs">
            {data.llm_configured
              ? `Chat model ${data.chat_model} · embeddings ${data.embedding_model}`
              : "The backend has no Gemini API key: search uses keyword relevance, resume extraction and match explanations use rule-based fallbacks, and the career assistant is unavailable."}
          </dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-slate-500">
        Last successful check: {formatTime(dataUpdatedAt)}
        {error && <span className="ml-2 font-medium text-red-700">Latest check failed: {error.message}</span>}
      </p>
    </section>
  );
}
