import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from "react";

import type { SessionStore } from "./sessionStore";

interface SessionContextValue {
  sessionId: string;
  persistent: boolean;
  /** Switch to an existing session key. Throws InvalidSessionIdError for a malformed key. */
  replaceSession(id: string): void;
  /** Abandon the current session and start a new one. */
  startNewSession(): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * Exposes the session key to React. Every session change clears TanStack Query's cache, so no
 * data fetched under the previous key can be shown under the new one. Session-scoped query keys
 * also include the session id (see sessionKey()), so a re-render after the switch fetches anew.
 */
export function SessionProvider({ store, children }: { store: SessionStore; children: ReactNode }) {
  const queryClient = useQueryClient();
  const sessionId = useSyncExternalStore(store.subscribe, store.get, store.get);

  const replaceSession = useCallback(
    (id: string) => {
      const before = store.get();
      store.replace(id);
      if (store.get() !== before) queryClient.clear();
    },
    [store, queryClient],
  );

  const startNewSession = useCallback(() => {
    store.reset();
    queryClient.clear();
  }, [store, queryClient]);

  const value = useMemo(
    () => ({ sessionId, persistent: store.persistent, replaceSession, startNewSession }),
    [sessionId, store, replaceSession, startNewSession],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}

/** Prefix for every session-scoped query key, e.g. sessionKey(id, "resumes"). */
export function sessionKey(sessionId: string, ...parts: unknown[]): unknown[] {
  return ["session", sessionId, ...parts];
}
