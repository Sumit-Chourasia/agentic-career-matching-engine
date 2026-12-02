import type { QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

import { type ApiClient, createApiClient } from "../api/client";
import { AppProviders } from "../app/AppProviders";
import { createQueryClient } from "../app/queryClient";
import { createSessionStore, type SessionStore } from "../session/sessionStore";
import { TEST_API } from "./server";

/** In-memory Storage for tests (and to simulate quota failures). */
export class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  failWrites = false;
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new DOMException("quota", "QuotaExceededError");
    this.data.set(key, value);
  }
}

/** A file the app put into a multipart request body (recorded before fetch sends it). */
export interface SentFile {
  path: string;
  field: string;
  name: string;
  size: number;
}

export interface TestContext {
  queryClient: QueryClient;
  apiClient: ApiClient;
  sessionStore: SessionStore;
  storage: MemoryStorage;
  /**
   * Files sent in multipart bodies. Recorded here because, under jsdom, an MSW handler cannot read
   * a multipart body (it hangs); the node-environment API client tests cover the real encoding.
   */
  sentFiles: SentFile[];
}

export function createTestContext(): TestContext {
  const storage = new MemoryStorage();
  const sessionStore = createSessionStore(storage);
  const queryClient = createQueryClient();
  const sentFiles: SentFile[] = [];
  const recordingFetch: typeof fetch = (input, init) => {
    if (init?.body instanceof FormData) {
      for (const [field, value] of init.body.entries()) {
        if (typeof value !== "string") {
          sentFiles.push({ path: new URL(String(input)).pathname, field, name: value.name, size: value.size });
        }
      }
    }
    return fetch(input, init);
  };
  // Zero retry delay keeps retry tests fast; retry COUNT and rules are unchanged.
  const apiClient = createApiClient({
    baseUrl: TEST_API,
    getSessionId: sessionStore.get,
    retryDelaysMs: [0, 0],
    fetchImpl: recordingFetch,
  });
  return { queryClient, apiClient, sessionStore, storage, sentFiles };
}

export function renderWithProviders(ui: ReactNode, ctx: TestContext = createTestContext()) {
  const result = render(
    <AppProviders queryClient={ctx.queryClient} apiClient={ctx.apiClient} sessionStore={ctx.sessionStore}>
      {ui}
    </AppProviders>,
  );
  return { ...result, ...ctx };
}
