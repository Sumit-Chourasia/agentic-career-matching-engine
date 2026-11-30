import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from "react";

import { parseSessionId, type SessionStore } from "./sessionStore";

interface SessionContextValue {
  sessionId: string;
  persistent: boolean;
  /**
   * True only if `id` is the session active RIGHT NOW (reads the store, not the last render).
   * Async callbacks use it to drop results that belong to a session the user has left.
   */
  isCurrentSession(id: string): boolean;
  /** Switch to an existing session key. Throws InvalidSessionIdError for a malformed key. */
  replaceSession(id: string): void;
  /** Abandon the current session and start a new one. */
  startNewSession(): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * Exposes the session key to React and performs session switches safely, in this order:
 *   1. validate the new key (an invalid import changes nothing)
 *   2. cancel every in-flight query -- their AbortSignals fire, so pending requests stop and a
 *      late response can no longer be written anywhere (TanStack reverts cancelled queries
 *      instead of putting them in an error state, so the UI shows no error)
 *   3. clear the whole cache (queries + mutations) -- nothing fetched for the old session stays
 *   4. switch the store, which re-renders consumers with the new session id
 * Session-scoped query keys embed the session id (see queryKeys.ts), so after step 4 every
 * session query is a different cache entry that is fetched fresh under the new session.
 *
 * Mutations are NOT stopped by steps 2-3 (TanStack cannot abort them and clear() does not detach
 * a running mutation): use useSessionMutation, which captures the session at mutate time and
 * skips callbacks for a session that is no longer current. AppShell also remounts the page area
 * on every switch, so no component state survives into the new session.
 */
export function SessionProvider({ store, children }: { store: SessionStore; children: ReactNode }) {
  const queryClient = useQueryClient();
  const sessionId = useSyncExternalStore(store.subscribe, store.get, store.get);

  const isCurrentSession = useCallback((id: string) => id === store.get(), [store]);

  const discardSessionData = useCallback(() => {
    void queryClient.cancelQueries(); // aborts in-flight fetches synchronously; promise only settles
    queryClient.clear();
  }, [queryClient]);

  const replaceSession = useCallback(
    (id: string) => {
      const next = parseSessionId(id); // throws InvalidSessionIdError before anything changes
      if (next === store.get()) return;
      discardSessionData();
      store.replace(next);
    },
    [store, discardSessionData],
  );

  const startNewSession = useCallback(() => {
    discardSessionData();
    store.reset();
  }, [store, discardSessionData]);

  const value = useMemo(
    () => ({ sessionId, persistent: store.persistent, isCurrentSession, replaceSession, startNewSession }),
    [sessionId, store, isCurrentSession, replaceSession, startNewSession],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
