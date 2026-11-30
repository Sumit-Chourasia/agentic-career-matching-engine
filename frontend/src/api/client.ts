/**
 * The single HTTP client for the backend.
 *
 * - Base URL from config; X-Session-ID attached unless a call opts out (`session: false`).
 *   The session id is resolved ONCE per request (before any retry), so every attempt of the same
 *   logical request carries the same id even if the user switches session mid-retry.
 * - JSON bodies set Content-Type; FormData bodies do NOT, so the browser writes the multipart
 *   boundary itself.
 * - Every attempt has an AbortController timeout; callers may also pass their own AbortSignal.
 * - Retries: GET only, and only for transient failures (network, timeout, 5xx), with a short
 *   fixed backoff. POST/DELETE are never retried -- they may not be idempotent (e.g. a resume
 *   upload or an agent message). This is the ONLY retry layer: TanStack Query retries are off.
 * - Errors are always ApiError (see errors.ts). Nothing here logs bodies or the session key.
 */
import { ApiError, httpError } from "./errors";

export type HttpMethod = "GET" | "POST" | "DELETE";

/** Per-call timeout presets. Long = resume processing, AI matching/explanations, agent turns. */
export const TIMEOUTS = { default: 15_000, search: 30_000, long: 300_000 } as const;

export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [400, 1200];

type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  method?: HttpMethod;
  query?: Record<string, QueryValue>;
  json?: unknown;
  formData?: FormData;
  /** Attach X-Session-ID (default true). Only public endpoints such as /health opt out. */
  session?: boolean;
  /**
   * Use this session id instead of the store's current one. Session-scoped queries pass the id
   * embedded in their query key (sessionIdOf), so the header and the cache key always agree.
   */
  sessionId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ApiClientConfig {
  baseUrl: string;
  getSessionId: () => string;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: readonly number[];
}

export interface ApiClient {
  request<T>(path: string, options?: RequestOptions): Promise<T>;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(baseUrl + path);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError({ kind: "aborted", message: "The request was cancelled." }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new ApiError({ kind: "aborted", message: "The request was cancelled." }));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  const doFetch = config.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const retryDelays = config.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  async function attempt<T>(url: string, method: HttpMethod, options: RequestOptions, sessionId: string | null): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    let body: BodyInit | undefined;
    if (options.formData) {
      body = options.formData; // no Content-Type: the runtime adds multipart + boundary
    } else if (options.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(options.json);
    }
    if (sessionId !== null) headers.set("X-Session-ID", sessionId);

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? TIMEOUTS.default);
    const external = options.signal;
    const onExternalAbort = () => controller.abort();
    if (external?.aborted) controller.abort();
    external?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      let response: Response;
      try {
        response = await doFetch(url, { method, headers, body, signal: controller.signal });
      } catch {
        if (timedOut) throw new ApiError({ kind: "timeout", message: "The server took too long to respond." });
        if (external?.aborted) throw new ApiError({ kind: "aborted", message: "The request was cancelled." });
        throw new ApiError({ kind: "network", message: "Could not reach the server. Check that the backend is running." });
      }

      const requestId = response.headers.get("X-Request-ID");
      const text = response.status === 204 ? "" : await response.text();
      let parsed: unknown = null;
      let parseFailed = false;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parseFailed = true;
        }
      }
      if (!response.ok) throw httpError(response.status, parsed, requestId);
      if (parseFailed) {
        throw new ApiError({
          kind: "invalid_response",
          status: response.status,
          requestId,
          message: "The server returned a response that could not be read.",
        });
      }
      return (text ? parsed : undefined) as T;
    } catch (error) {
      // A timeout/cancel can also fire while the body is being read.
      if (error instanceof ApiError) throw error;
      if (timedOut) throw new ApiError({ kind: "timeout", message: "The server took too long to respond." });
      if (external?.aborted) throw new ApiError({ kind: "aborted", message: "The request was cancelled." });
      throw new ApiError({ kind: "network", message: "The connection was interrupted." });
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }

  return {
    async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
      const method = options.method ?? "GET";
      const url = buildUrl(config.baseUrl, path, options.query);
      const maxRetries = method === "GET" ? retryDelays.length : 0;
      // Captured once: retries below reuse it rather than re-reading the (possibly switched) store.
      const sessionId = options.session === false ? null : (options.sessionId ?? config.getSessionId());
      for (let retry = 0; ; retry++) {
        try {
          return await attempt<T>(url, method, options, sessionId);
        } catch (error) {
          const canRetry =
            error instanceof ApiError && error.isTransient && retry < maxRetries && !options.signal?.aborted;
          if (!canRetry) throw error;
          await sleep(retryDelays[retry] ?? 0, options.signal);
        }
      }
    },
  };
}
