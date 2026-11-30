import { useQueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AppProviders } from "../app/AppProviders";
import { createTestContext, MemoryStorage, type TestContext } from "../test/utils";
import { generateSessionId, isValidSessionId, SESSION_ID_PATTERN } from "./sessionId";
import { useSession } from "./SessionProvider";
import { createSessionStore, InvalidSessionIdError, SESSION_STORAGE_KEY } from "./sessionStore";

// The backend's own check (backend/app/api/deps.py), duplicated here on purpose as an
// independent oracle: if either side changes, this test fails.
const BACKEND_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

describe("generateSessionId", () => {
  it("produces 43-char URL-safe base64 keys the backend accepts", () => {
    for (let i = 0; i < 200; i++) {
      const id = generateSessionId();
      expect(id).toHaveLength(43);
      expect(id).toMatch(/^[A-Za-z0-9_-]+$/); // no '+', '/', '='
      expect(id).toMatch(BACKEND_PATTERN);
    }
    expect(SESSION_ID_PATTERN.source).toBe(BACKEND_PATTERN.source);
  });

  it("uses the browser CSPRNG and yields unique keys", () => {
    const spy = vi.spyOn(crypto, "getRandomValues");
    const ids = new Set(Array.from({ length: 500 }, () => generateSessionId()));
    expect(ids.size).toBe(500);
    expect(spy).toHaveBeenCalledTimes(500);
  });

  it("validates format", () => {
    expect(isValidSessionId("short")).toBe(false);
    expect(isValidSessionId("has space in the key 1234")).toBe(false);
    expect(isValidSessionId("a".repeat(65))).toBe(false);
    expect(isValidSessionId(generateSessionId())).toBe(true);
  });
});

describe("createSessionStore", () => {
  it("creates and persists a key on first use, then reuses it", () => {
    const storage = new MemoryStorage();
    const first = createSessionStore(storage);
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBe(first.get());
    expect(createSessionStore(storage).get()).toBe(first.get()); // e.g. after a page refresh
  });

  it("replaces a corrupted stored value", () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, "not a valid key!");
    const store = createSessionStore(storage);
    expect(isValidSessionId(store.get())).toBe(true);
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBe(store.get());
  });

  it("validates imported keys and notifies subscribers on change", () => {
    const storage = new MemoryStorage();
    const store = createSessionStore(storage);
    const listener = vi.fn();
    store.subscribe(listener);
    expect(() => store.replace("bad key")).toThrow(InvalidSessionIdError);
    expect(listener).not.toHaveBeenCalled();
    store.replace("  Imported_Session-Key-0001  "); // surrounding whitespace is trimmed
    expect(store.get()).toBe("Imported_Session-Key-0001");
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBe("Imported_Session-Key-0001");
    expect(listener).toHaveBeenCalledTimes(1);
    const before = store.get();
    expect(store.reset()).not.toBe(before);
  });

  it("keeps working in memory when storage writes fail", () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const store = createSessionStore(storage);
    expect(isValidSessionId(store.get())).toBe(true);
    expect(store.persistent).toBe(false);
  });

  it("works with no storage at all", () => {
    const store = createSessionStore(null);
    expect(store.persistent).toBe(false);
    expect(isValidSessionId(store.get())).toBe(true);
  });
});

describe("SessionProvider", () => {
  function setup(ctx: TestContext = createTestContext()) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppProviders queryClient={ctx.queryClient} apiClient={ctx.apiClient} sessionStore={ctx.sessionStore}>
        {children}
      </AppProviders>
    );
    const hook = renderHook(() => ({ session: useSession(), queryClient: useQueryClient() }), { wrapper });
    return { ...ctx, hook };
  }

  it("clears every cached query when switching sessions", () => {
    const { hook, storage } = setup();
    const { queryClient } = hook.result.current;
    const oldId = hook.result.current.session.sessionId;
    queryClient.setQueryData(["session", oldId, "resumes"], [{ id: "r1" }]);
    queryClient.setQueryData(["health"], { status: "ok" });

    act(() => hook.result.current.session.replaceSession("Imported_Session-Key-0002"));

    expect(hook.result.current.session.sessionId).toBe("Imported_Session-Key-0002");
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBe("Imported_Session-Key-0002");
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("clears the cache when starting a new session", () => {
    const { hook } = setup();
    const { queryClient } = hook.result.current;
    const oldId = hook.result.current.session.sessionId;
    queryClient.setQueryData(["session", oldId, "resumes"], [{ id: "r1" }]);
    act(() => hook.result.current.session.startNewSession());
    expect(hook.result.current.session.sessionId).not.toBe(oldId);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("keeps the cache when an import is rejected or the key is unchanged", () => {
    const { hook } = setup();
    const { queryClient } = hook.result.current;
    const id = hook.result.current.session.sessionId;
    queryClient.setQueryData(["session", id, "resumes"], []);
    expect(() => hook.result.current.session.replaceSession("x")).toThrow(InvalidSessionIdError);
    act(() => hook.result.current.session.replaceSession(id));
    expect(queryClient.getQueryCache().getAll()).toHaveLength(1);
  });
});
