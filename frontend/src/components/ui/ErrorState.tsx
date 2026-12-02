import { AlertTriangle, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { ApiError, isCancellation } from "../../api/errors";
import { Button } from "./Button";
import { cx } from "./cx";

interface ErrorStateProps {
  /** The failure. ApiError messages are already user-safe; other errors get a generic message. */
  error: unknown;
  title?: ReactNode;
  /** Replaces the derived message, for failures that need a domain explanation (e.g. a 409). */
  message?: ReactNode;
  onRetry?: () => void;
  /** True while the retry is running. */
  retrying?: boolean;
  /** "block" fills a content area; "inline" fits inside a card or form. */
  variant?: "block" | "inline";
  className?: string;
}

function messageFor(error: unknown): string {
  // The backend's 401 text is about a header; tell the user what they can actually do.
  if (error instanceof ApiError && error.status === 401) {
    return "This browser's session key was not accepted. Open “Session” and start a new session.";
  }
  if (error instanceof ApiError) return error.message;
  return "Something unexpected went wrong.";
}

/**
 * A failed load or action, announced to screen readers (role="alert"), with the backend request
 * id for support and an optional retry. Renders nothing for a deliberate cancellation (e.g. a
 * session switch): that is not a failure the user should see.
 */
export function ErrorState({
  error,
  title = "Something went wrong",
  message,
  onRetry,
  retrying = false,
  variant = "block",
  className,
}: ErrorStateProps) {
  if (isCancellation(error)) return null;
  const requestId = error instanceof ApiError ? error.requestId : null;
  return (
    <div
      role="alert"
      className={cx(
        "flex gap-3 rounded-card border border-danger-200 bg-danger-50 text-danger-700",
        variant === "block" ? "flex-col items-center px-6 py-10 text-center" : "items-start p-4",
        className,
      )}
    >
      <AlertTriangle className={cx("shrink-0", variant === "block" ? "size-7" : "mt-0.5 size-5")} aria-hidden="true" />
      <div className={cx("min-w-0", variant === "inline" && "flex-1")}>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-1 text-sm">{message ?? messageFor(error)}</p>
        {requestId && <p className="mt-1 font-mono text-xs opacity-80">Reference: {requestId}</p>}
      </div>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} loading={retrying} className="shrink-0">
          {!retrying && <RefreshCw aria-hidden="true" />}
          Retry
        </Button>
      )}
    </div>
  );
}
