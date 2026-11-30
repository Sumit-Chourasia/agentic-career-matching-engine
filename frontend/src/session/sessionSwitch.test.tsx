/**
 * Session switching while a session-scoped request is in flight. Uses a real query component
 * built with the documented pattern (sessionQueryKey + sessionIdOf), a real QueryClient, the
 * real API client and MSW standing in for the backend.
 */
import { useQuery } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { useApi } from "../api/ApiProvider";
import { server, TEST_API } from "../test/server";
import { createTestContext, renderWithProviders } from "../test/utils";
import { sessionIdOf, sessionQueryKey } from "./queryKeys";
import { useSession } from "./SessionProvider";

const B = "SessionB_switched_target_01";

interface Probe {
  signals: AbortSignal[];
  statuses: string[];
  switchTo?: (id: string) => void;
}

/** A stand-in for a future feature component (e.g. "my resumes"). */
function SessionResumes({ probe }: { probe: Probe }) {
  const api = useApi();
  const { sessionId, replaceSession } = useSession();
  probe.switchTo = replaceSession;
  const query = useQuery({
    queryKey: sessionQueryKey(sessionId, "resumes"),
    queryFn: ({ queryKey, signal }) => {
      probe.signals.push(signal);
      return api.request<string[]>("/resumes", { sessionId: sessionIdOf(queryKey), signal });
    },
  });
  probe.statuses.push(query.status);
  if (query.isError) return <p role="alert">Error: {query.error.message}</p>;
  if (query.isPending) return <p>Loading resumes…</p>;
  return <ul aria-label="resumes">{query.data.map((r) => <li key={r}>{r}</li>)}</ul>;
}

/** Backend stand-in: each session sees only its own resumes; session A's answer is slow. */
function serveResumesPerSession(oldSession: string, requests: (string | null)[]) {
  server.use(
    http.get(`${TEST_API}/resumes`, async ({ request }) => {
      const sid = request.headers.get("X-Session-ID");
      requests.push(sid);
      if (sid === oldSession) {
        await delay(150);
        return HttpResponse.json(["old-session-resume.pdf"]);
      }
      return HttpResponse.json(["new-session-resume.pdf"]);
    }),
    http.get(`${TEST_API}/health`, () => HttpResponse.json({}, { status: 404 })),
  );
}

describe("switching session with a request in flight", () => {
  it("cancels in-flight queries BEFORE clearing the cache, then fetches under the new session", async () => {
    const ctx = createTestContext();
    const oldSession = ctx.sessionStore.get();
    const requests: (string | null)[] = [];
    serveResumesPerSession(oldSession, requests);
    // Record the order of cancel/clear and which session the store held at that moment, while
    // keeping the real implementations (the test must see real cancellation).
    const order: string[] = [];
    const storeState = () => (ctx.sessionStore.get() === oldSession ? "old" : "new");
    const realCancel = ctx.queryClient.cancelQueries.bind(ctx.queryClient);
    const realClear = ctx.queryClient.clear.bind(ctx.queryClient);
    ctx.queryClient.cancelQueries = ((...args: Parameters<typeof realCancel>) => {
      order.push(`cancel:store=${storeState()}`);
      return realCancel(...args);
    }) as typeof realCancel;
    ctx.queryClient.clear = () => {
      order.push(`clear:store=${storeState()}`);
      realClear();
    };

    const probe: Probe = { signals: [], statuses: [] };
    renderWithProviders(<SessionResumes probe={probe} />, ctx);
    await waitFor(() => expect(probe.signals).toHaveLength(1)); // session A request in flight
    const oldSignal = probe.signals[0];
    expect(oldSignal?.aborted).toBe(false);

    act(() => probe.switchTo?.(B));

    expect(order).toEqual(["cancel:store=old", "clear:store=old"]); // both before the store switch
    expect(oldSignal?.aborted).toBe(true); // the in-flight request was actually aborted
    expect(ctx.sessionStore.get()).toBe(B);
    expect(await screen.findByText("new-session-resume.pdf")).toBeInTheDocument();
    expect(requests).toEqual([oldSession, B]);
  });

  it("never lets the old session's late response reach the new session's cache or UI", async () => {
    const ctx = createTestContext();
    const oldSession = ctx.sessionStore.get();
    const requests: (string | null)[] = [];
    serveResumesPerSession(oldSession, requests);
    const probe: Probe = { signals: [], statuses: [] };
    renderWithProviders(<SessionResumes probe={probe} />, ctx);
    await waitFor(() => expect(probe.signals).toHaveLength(1));

    act(() => probe.switchTo?.(B));
    expect(await screen.findByText("new-session-resume.pdf")).toBeInTheDocument();
    await act(() => delay(250)); // well past the old request's 150 ms response time

    expect(screen.queryByText("old-session-resume.pdf")).not.toBeInTheDocument();
    const keys = ctx.queryClient.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys).toEqual([["session", B, "resumes"]]); // nothing cached for the old session
    expect(ctx.queryClient.getQueryData(["session", oldSession, "resumes"])).toBeUndefined();
  });

  it("does not present the cancellation as an error", async () => {
    const ctx = createTestContext();
    serveResumesPerSession(ctx.sessionStore.get(), []);
    const probe: Probe = { signals: [], statuses: [] };
    renderWithProviders(<SessionResumes probe={probe} />, ctx);
    await waitFor(() => expect(probe.signals).toHaveLength(1));

    act(() => probe.switchTo?.(B));
    expect(await screen.findByText("new-session-resume.pdf")).toBeInTheDocument();
    await act(() => delay(250));

    expect(probe.statuses).not.toContain("error");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("an invalid import cancels and clears nothing", async () => {
    const ctx = createTestContext();
    serveResumesPerSession(ctx.sessionStore.get(), []);
    const probe: Probe = { signals: [], statuses: [] };
    renderWithProviders(<SessionResumes probe={probe} />, ctx);
    await waitFor(() => expect(probe.signals).toHaveLength(1));
    const cancel = vi.spyOn(ctx.queryClient, "cancelQueries");
    const clear = vi.spyOn(ctx.queryClient, "clear");

    expect(() => probe.switchTo?.("not a key")).toThrow();
    expect(cancel).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(probe.signals[0]?.aborted).toBe(false);
  });
});
