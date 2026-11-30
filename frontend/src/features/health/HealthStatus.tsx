import { AlertTriangle, CheckCircle2, CircleSlash, RefreshCw, Sparkles, XCircle } from "lucide-react";

import { ApiError, isCancellation } from "../../api/errors";
import type { HealthResponse } from "../../api/types";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardBody, CardHeader } from "../../components/ui/Card";
import { cx } from "../../components/ui/cx";
import { ErrorState } from "../../components/ui/ErrorState";
import { Spinner } from "../../components/ui/Spinner";
import { useHealth } from "./useHealth";

type Tone = Extract<BadgeTone, "success" | "warning" | "danger">;

/** Tinted panel per tone for the detailed view (same palette as Badge). */
const panelTone: Record<Tone, string> = {
  success: "border-success-200 bg-success-50 text-success-700",
  warning: "border-warning-200 bg-warning-50 text-warning-700",
  danger: "border-danger-200 bg-danger-50 text-danger-700",
};

interface Summary {
  tone: Tone;
  backend: string;
  detail: string | null;
}

/** Interprets the REAL /health body. Database problems and missing AI keys are different things. */
function summarize(health: HealthResponse): Summary {
  if (!health.database.ok) {
    return { tone: "danger", backend: "Backend reachable, database unavailable", detail: health.database.error };
  }
  if (health.status === "degraded") {
    return { tone: "warning", backend: "Backend degraded", detail: "Vector search extension (pgvector) not available." };
  }
  return { tone: "success", backend: "Backend online", detail: null };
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
  const retry = () => void refetch();

  // A cancelled check (e.g. during a session switch) is not a failure: keep showing "checking".
  if (isPending || (!data && isCancellation(error))) {
    return (
      <div role="status" className="inline-flex items-center gap-2 text-sm text-fg-muted">
        <Spinner />
        <span>Checking backend…</span>
      </div>
    );
  }

  // No successful check yet: the backend is unreachable or erroring.
  if (!data) {
    const err = error ?? new Error("unknown");
    if (variant === "detailed") {
      return <ErrorState error={err} title={describeError(err)} onRetry={retry} retrying={isFetching} />;
    }
    return (
      <div role="alert" className="inline-flex items-center gap-2">
        <Badge tone="danger">
          <XCircle aria-hidden="true" />
          {describeError(err)}
        </Badge>
        <Button variant="ghost" size="sm" onClick={retry} loading={isFetching}>
          {!isFetching && <RefreshCw aria-hidden="true" />}
          Retry
        </Button>
      </div>
    );
  }

  const summary = summarize(data);
  const StatusIcon = summary.tone === "success" ? CheckCircle2 : summary.tone === "warning" ? AlertTriangle : XCircle;
  const ai = data.llm_configured
    ? { tone: "ai" as const, panel: "border-ai-200 bg-ai-50 text-ai-800", Icon: Sparkles, label: "AI features available" }
    : { tone: "warning" as const, panel: panelTone.warning, Icon: CircleSlash, label: "AI features not configured" };

  if (variant === "compact") {
    return (
      <div className="flex flex-wrap items-center gap-2" role="status" aria-label="Backend status">
        <Badge tone={summary.tone}>
          <StatusIcon aria-hidden="true" />
          {summary.backend}
        </Badge>
        <Badge tone={ai.tone}>
          <ai.Icon aria-hidden="true" />
          {ai.label}
        </Badge>
        {error && <span className="text-xs font-medium text-danger-700">Last check failed</span>}
      </div>
    );
  }

  return (
    <Card as="section" aria-label="Backend status">
      <CardHeader
        title="System status"
        description="Live from the backend's /health endpoint, refreshed every 30 seconds."
        actions={
          <Button variant="secondary" size="sm" onClick={retry} loading={isFetching}>
            {!isFetching && <RefreshCw aria-hidden="true" />}
            Refresh
          </Button>
        }
      />
      <CardBody>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div className={cx("rounded-control border p-4", panelTone[summary.tone])}>
            <dt className="flex items-center gap-2 text-sm font-semibold">
              <StatusIcon className="size-4 shrink-0" aria-hidden="true" /> {summary.backend}
            </dt>
            <dd className="mt-1.5 text-sm tabular-nums">
              {summary.detail ??
                `Database OK · ${data.database.jobs ?? 0} jobs indexed · ${data.database.latency_ms} ms`}
            </dd>
          </div>
          <div className={cx("rounded-control border p-4", ai.panel)}>
            <dt className="flex items-center gap-2 text-sm font-semibold">
              <ai.Icon className="size-4 shrink-0" aria-hidden="true" /> {ai.label}
            </dt>
            <dd className="mt-1.5 text-sm">
              {data.llm_configured
                ? `Chat model ${data.chat_model} · embeddings ${data.embedding_model}`
                : "The backend has no Gemini API key: search uses keyword relevance, resume extraction and match explanations use rule-based fallbacks, and the career assistant is unavailable."}
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-fg-subtle">
          Last successful check: <span className="tabular-nums">{formatTime(dataUpdatedAt)}</span>
          {error && <span className="ml-2 font-medium text-danger-700">Latest check failed: {error.message}</span>}
        </p>
      </CardBody>
    </Card>
  );
}
