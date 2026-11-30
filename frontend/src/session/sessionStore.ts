/**
 * Holds the anonymous session key the backend uses to scope resumes and conversations.
 *
 * This is NOT authentication: whoever holds the key can read that session's data. It lives in
 * localStorage so a refresh keeps access; it is never put in URLs and never logged.
 * Framework-free (get/replace/reset/subscribe) so the API client can read it outside React and
 * React can subscribe via useSyncExternalStore.
 */
import { generateSessionId, isValidSessionId, SessionIdSchema } from "./sessionId";

export const SESSION_STORAGE_KEY = "career-agent.session.v1";

export interface SessionStore {
  get(): string;
  /** Switch to an existing key (validated). Throws InvalidSessionIdError. */
  replace(id: string): void;
  /** Start a brand-new session; returns the new key. */
  reset(): string;
  subscribe(listener: () => void): () => void;
  /** False when storage is unavailable (e.g. blocked): the key then lasts only for this tab. */
  readonly persistent: boolean;
}

export class InvalidSessionIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSessionIdError";
  }
}

/** Validates and normalises (trims) a session key without changing any state. */
export function parseSessionId(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) throw new InvalidSessionIdError(parsed.error.issues[0]?.message ?? "Invalid session key.");
  return parsed.data;
}

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // access itself can throw when storage is disabled
  }
}

export function createSessionStore(storage: Storage | null = browserStorage()): SessionStore {
  const listeners = new Set<() => void>();
  let persistent = storage !== null;

  function read(): string | null {
    try {
      return storage?.getItem(SESSION_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  function write(id: string) {
    try {
      storage?.setItem(SESSION_STORAGE_KEY, id);
    } catch {
      persistent = false; // quota / privacy mode: keep working in memory
    }
  }

  const stored = read();
  let current = isValidSessionId(stored) ? stored : generateSessionId();
  if (current !== stored) write(current);

  function set(id: string) {
    if (id === current) return;
    current = id;
    write(id);
    listeners.forEach((listener) => listener());
  }

  return {
    get: () => current,
    replace(id: string) {
      set(parseSessionId(id));
    },
    reset() {
      set(generateSessionId());
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get persistent() {
      return persistent;
    },
  };
}
