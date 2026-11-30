import { type ApiClient, TIMEOUTS } from "./client";
import { ApiError } from "./errors";
import type { HealthResponse } from "./types";

/**
 * GET /health (public: no session header). The backend answers 200 when the database is
 * reachable and 503 -- with the SAME HealthResponse body, status "degraded" -- when it is not.
 * A 503 with that body is therefore a successful health report (backend up, database down),
 * not a failure; only network errors/timeouts/other statuses mean "backend unreachable".
 * This never triggers an LLM call: the backend reports llm_configured from its own config.
 */
export async function fetchHealth(api: ApiClient, signal?: AbortSignal): Promise<HealthResponse> {
  try {
    return await api.request<HealthResponse>("/health", { session: false, signal, timeoutMs: TIMEOUTS.default });
  } catch (error) {
    if (error instanceof ApiError && error.status === 503 && isHealthResponse(error.body)) return error.body;
    throw error;
  }
}

/** Minimal runtime guard (not a re-declaration of the type) for the 503 body. */
function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.status === "ok" || v.status === "degraded") &&
    typeof v.llm_configured === "boolean" &&
    typeof v.database === "object" &&
    v.database !== null
  );
}
