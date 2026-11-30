/**
 * One error type for every failed API call, normalised from the backend's documented shapes:
 *   {"detail": "text"}                                   ErrorResponse (string detail)
 *   {"detail": {"code", "message"}}                      ErrorResponse (structured detail)
 *   {"detail": [{"loc", "msg", "type"}]}                 HTTPValidationError (422)
 *   {"detail": "internal server error", "request_id"}    InternalErrorResponse (500)
 * plus client-side failures (network, timeout, caller cancellation, unparseable body).
 * Messages never contain request bodies, resume text or the session key.
 */
import { isCancelledError } from "@tanstack/react-query";

export type ApiErrorKind = "http" | "network" | "timeout" | "aborted" | "invalid_response";

export interface FieldError {
  /** Dotted location from FastAPI, e.g. "body.filters.min_salary". */
  location: string;
  message: string;
}

interface ApiErrorInit {
  kind: ApiErrorKind;
  message: string;
  status?: number | null;
  code?: string | null;
  requestId?: string | null;
  fieldErrors?: FieldError[];
  body?: unknown;
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  /** HTTP status, or null when no response was received. */
  readonly status: number | null;
  /** Machine-readable code from {"detail": {"code"}} (e.g. "llm_unavailable"), if provided. */
  readonly code: string | null;
  /** X-Request-ID header (or request_id body field) for support/diagnostics. */
  readonly requestId: string | null;
  readonly fieldErrors: FieldError[];
  /** Parsed JSON body of an HTTP error, for callers that understand a specific shape. */
  readonly body: unknown;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.kind = init.kind;
    this.status = init.status ?? null;
    this.code = init.code ?? null;
    this.requestId = init.requestId ?? null;
    this.fieldErrors = init.fieldErrors ?? [];
    this.body = init.body;
  }

  /** Worth retrying: no response at all, a timeout, or a server-side (5xx) failure. */
  get isTransient(): boolean {
    return this.kind === "network" || this.kind === "timeout" || (this.status !== null && this.status >= 500);
  }
}

/**
 * True for requests that were deliberately cancelled (caller AbortSignal, unmount, or a session
 * switch). Cancellation is an expected control-flow event, not a failure: never show it as an error.
 */
export function isCancellation(error: unknown): boolean {
  return (error instanceof ApiError && error.kind === "aborted") || isCancelledError(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toFieldErrors(detail: unknown[]): FieldError[] {
  return detail.filter(isRecord).map((item) => ({
    location: Array.isArray(item.loc) ? item.loc.join(".") : "",
    message: typeof item.msg === "string" ? item.msg : "Invalid value",
  }));
}

/** Builds an ApiError for a non-2xx response. `body` is the parsed JSON (or null). */
export function httpError(status: number, body: unknown, requestIdHeader: string | null): ApiError {
  let message = `Request failed with status ${status}`;
  let code: string | null = null;
  let fieldErrors: FieldError[] = [];
  let requestId = requestIdHeader;

  if (isRecord(body)) {
    const { detail } = body;
    if (typeof body.request_id === "string") requestId = body.request_id;
    if (typeof detail === "string") {
      message = status >= 500 && detail === "internal server error" ? "The server hit an unexpected error." : detail;
    } else if (isRecord(detail) && typeof detail.message === "string") {
      message = detail.message;
      code = typeof detail.code === "string" ? detail.code : null;
    } else if (Array.isArray(detail)) {
      fieldErrors = toFieldErrors(detail);
      message = "The request was invalid.";
    }
  }
  return new ApiError({ kind: "http", status, message, code, fieldErrors, requestId, body });
}
