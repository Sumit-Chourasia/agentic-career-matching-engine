/**
 * Query-key conventions.
 *
 * Session-scoped data (resumes, matches, conversations, ...) MUST use sessionQueryKey(): the
 * session id is the key's second element, so two sessions can never share a cache entry, and
 * the queryFn can send exactly that session id (see sessionIdOf). Public data (e.g. /health)
 * uses publicQueryKey() and never contains a session id.
 *
 * Pattern for feature queries:
 *   const { sessionId } = useSession();
 *   useQuery({
 *     queryKey: sessionQueryKey(sessionId, "resumes"),
 *     queryFn: ({ queryKey, signal }) =>
 *       api.request<Resume[]>("/resumes", { sessionId: sessionIdOf(queryKey), signal }),
 *   });
 * The header sent and the cache entry written are then derived from the same value.
 *
 * Pattern for feature mutations (see useSessionMutation):
 *   useSessionMutation({
 *     mutationFn: (file, { sessionId }) => api.request("/resumes/upload", { method: "POST", formData, sessionId }),
 *     onSuccess: (_data, _file, { sessionId }) =>
 *       queryClient.invalidateQueries({ queryKey: sessionQueryKey(sessionId, "resumes") }),
 *   });
 * Invalidate with the session id CAPTURED by the mutation, never the current one and never
 * ALL_SESSION_QUERIES: a mutation must only ever touch its own session's entries.
 */

export const SESSION_SCOPE = "session";
export const PUBLIC_SCOPE = "public";

export type SessionQueryKey<Parts extends readonly unknown[] = readonly unknown[]> = readonly [
  typeof SESSION_SCOPE,
  string,
  ...Parts,
];
export type PublicQueryKey<Parts extends readonly unknown[] = readonly unknown[]> = readonly [
  typeof PUBLIC_SCOPE,
  ...Parts,
];

export function sessionQueryKey<const Parts extends readonly unknown[]>(
  sessionId: string,
  ...parts: Parts
): SessionQueryKey<Parts> {
  return [SESSION_SCOPE, sessionId, ...parts] as const;
}

export function publicQueryKey<const Parts extends readonly unknown[]>(...parts: Parts): PublicQueryKey<Parts> {
  return [PUBLIC_SCOPE, ...parts] as const;
}

/** The session id a session-scoped key was built for -- pass it to the API client. */
export function sessionIdOf(queryKey: SessionQueryKey): string {
  return queryKey[1];
}

/**
 * Prefix matching session-scoped queries of EVERY session. Only for cross-session cleanup
 * (e.g. removing all session data); feature code must not use it to invalidate after a mutation.
 */
export const ALL_SESSION_QUERIES = [SESSION_SCOPE] as const;
