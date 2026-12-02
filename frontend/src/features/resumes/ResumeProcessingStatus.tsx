import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import type { ResumeOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";
import { explainEmbedding, explainExtraction, type StepExplanation } from "./processingExplanations";
import { useRetryEmbedding, useRetryExtraction } from "./resumeMutations";
import { embeddingView, extractionView, StatusBadge } from "./ResumeStatus";

interface ResumeProcessingStatusProps {
  resume: ResumeOut;
  /** Offer deliberate retry buttons for failed or interrupted steps (dashboard), or only report (upload result). */
  showActions?: boolean;
}

/**
 * The resume pipeline as the backend reports it: text stored -> profile extraction -> embedding.
 * Each step shows its real status, a plain explanation, the technical error tucked away under
 * "Details", and, if useful, a retry the user starts on purpose.
 */
export function ResumeProcessingStatus({ resume, showActions = false }: ResumeProcessingStatusProps) {
  const extraction = explainExtraction(resume);
  const embedding = explainEmbedding(resume);
  return (
    <ol aria-label="Processing steps" className="space-y-3">
      <Step title="Text stored" badge={<span className="text-xs text-fg-muted">{storedSummary(resume)}</span>} />
      <Step
        title="Profile extraction"
        badge={<StatusBadge view={extractionView(resume)} />}
        explanation={extraction}
        error={resume.extraction_error}
        action={showActions && extraction.retry === "extraction" ? <RetryExtraction resumeId={resume.id} /> : null}
      />
      <Step
        title="Semantic search embedding"
        badge={<StatusBadge view={embeddingView(resume)} />}
        explanation={embedding}
        // "unavailable" carries a config message (missing key) that the explanation already covers.
        error={resume.embedding_status === "unavailable" ? null : resume.embedding_error}
        action={showActions && embedding.retry === "embedding" ? <RetryEmbedding resumeId={resume.id} /> : null}
      />
    </ol>
  );
}

function storedSummary(resume: ResumeOut): string {
  const pages = resume.page_count !== null ? `${resume.page_count} page${resume.page_count === 1 ? "" : "s"} · ` : "";
  return `${pages}${resume.char_count.toLocaleString()} characters`;
}

function Step({
  title,
  badge,
  explanation,
  error,
  action,
}: {
  title: string;
  badge: ReactNode;
  explanation?: StepExplanation;
  error?: string | null;
  action?: ReactNode;
}) {
  return (
    <li className="rounded-control border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-fg">{title}</p>
        {badge}
      </div>
      {explanation && <p className="mt-1.5 text-xs text-fg-muted">{explanation.text}</p>}
      {error && (
        <details className="mt-1.5 text-xs text-fg-subtle">
          <summary className="cursor-pointer select-none rounded-sm">Details</summary>
          <p className="mt-1 break-words">{error}</p>
        </details>
      )}
      {action && <div className="mt-2.5">{action}</div>}
    </li>
  );
}

function RetryExtraction({ resumeId }: { resumeId: string }) {
  const retry = useRetryExtraction();
  return (
    <RetryControl
      label="Retry extraction"
      pendingLabel="Extracting profile…"
      note="Runs extraction again (one AI request when the server has Gemini configured), then the embedding."
      failureTitle="Extraction retry failed"
      // HTTP success is not extraction success: the backend records a failed attempt in the resume.
      outcome={retry.isSuccess && retry.data?.extraction_status !== "succeeded" ? "The retry finished, but extraction failed again." : null}
      pending={retry.isPending}
      error={retry.isError ? retry.error : null}
      onRetry={() => retry.mutate(resumeId)}
    />
  );
}

function RetryEmbedding({ resumeId }: { resumeId: string }) {
  const retry = useRetryEmbedding();
  return (
    <RetryControl
      label="Retry embedding"
      pendingLabel="Creating embedding…"
      note="Creates the semantic search vector from the extracted profile (one embedding request)."
      failureTitle="Embedding retry failed"
      outcome={retry.isSuccess && retry.data?.embedding_status !== "succeeded" ? "The retry finished, but the embedding could not be created." : null}
      pending={retry.isPending}
      error={retry.isError ? retry.error : null}
      onRetry={() => retry.mutate(resumeId)}
    />
  );
}

function RetryControl(props: {
  label: string;
  pendingLabel: string;
  note: string;
  failureTitle: string;
  /** Shown when the request completed but the step still did not succeed. */
  outcome: string | null;
  pending: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="secondary" size="sm" onClick={props.onRetry} loading={props.pending}>
          {!props.pending && <RefreshCw aria-hidden="true" />}
          {props.pending ? props.pendingLabel : props.label}
        </Button>
        <p className="text-xs text-fg-subtle">{props.note}</p>
      </div>
      {props.outcome && (
        <p role="status" className="text-xs font-medium text-danger-700">
          {props.outcome}
        </p>
      )}
      {props.error && <ErrorState variant="inline" title={props.failureTitle} error={props.error} />}
    </div>
  );
}
