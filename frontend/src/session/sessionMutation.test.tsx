/**
 * Mutations across a session switch (regression test for the scratch-probe finding: a late
 * session-A mutation result rendered in session B's UI and its onSuccess wrote a cache entry for
 * A after the cache was cleared). Real QueryClient, real API client, MSW as the backend.
 */
import { useQueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { useApi } from "../api/ApiProvider";
import { server, TEST_API } from "../test/server";
import { createTestContext, renderWithProviders } from "../test/utils";
import { sessionQueryKey } from "./queryKeys";
import { useSession } from "./SessionProvider";
import { useSessionMutation } from "./useSessionMutation";

const B = "SessionB_switched_target_01";

/** A stand-in for a future feature (e.g. resume upload) built with the documented pattern. */
function UploadProbe({ calls }: { calls: string[] }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { replaceSession } = useSession();
  const upload = useSessionMutation<string, string>({
    mutationFn: (name, { sessionId }) =>
      api.request<string>("/resumes/upload", { method: "POST", json: { name }, sessionId }),
    onSuccess: (data, _name, { sessionId }) => {
      calls.push(`success:${sessionId}`);
      queryClient.setQueryData(sessionQueryKey(sessionId, "resumes"), [data]);
    },
    onError: (_error, _name, { sessionId }) => calls.push(`error:${sessionId}`),
    onSettled: (_data, _error, _name, { sessionId }) => calls.push(`settled:${sessionId}`),
  });
  return (
    <div>
      <button type="button" onClick={() => upload.mutate("cv.pdf")}>
        Upload
      </button>
      <button type="button" onClick={() => replaceSession(B)}>
        Switch
      </button>
      <p>status: {upload.status}</p>
      {upload.isSuccess && <p>Uploaded: {upload.data}</p>}
      {upload.isError && <p role="alert">{upload.error?.message}</p>}
    </div>
  );
}

/** Backend stand-in: session A's upload is slow; the response names the session it was stored in. */
function serveUploads(oldSession: string, headers: (string | null)[], fail = false) {
  server.use(
    http.post(`${TEST_API}/resumes/upload`, async ({ request }) => {
      const sid = request.headers.get("X-Session-ID");
      headers.push(sid);
      if (sid === oldSession) await delay(150);
      if (fail) return HttpResponse.json({ detail: "upload rejected" }, { status: 400 });
      return HttpResponse.json(sid === oldSession ? "resume-of-A" : "resume-of-B");
    }),
  );
}

function cacheKeys(ctx: ReturnType<typeof createTestContext>) {
  return ctx.queryClient.getQueryCache().getAll().map((q) => q.queryKey);
}

describe("useSessionMutation", () => {
  it("runs callbacks and writes the cache for the session it was started in", async () => {
    const ctx = createTestContext();
    const A = ctx.sessionStore.get();
    const headers: (string | null)[] = [];
    serveUploads("none", headers);
    const calls: string[] = [];
    renderWithProviders(<UploadProbe calls={calls} />, ctx);

    await userEvent.click(screen.getByRole("button", { name: "Upload" }));

    expect(await screen.findByText("Uploaded: resume-of-B")).toBeInTheDocument(); // "B" = not the slow session
    expect(headers).toEqual([A]);
    expect(calls).toEqual([`success:${A}`, `settled:${A}`]);
    expect(cacheKeys(ctx)).toEqual([["session", A, "resumes"]]);
  });

  it("drops a late success from the previous session: no callbacks, no cache write, nothing rendered", async () => {
    const ctx = createTestContext();
    const A = ctx.sessionStore.get();
    const headers: (string | null)[] = [];
    serveUploads(A, headers);
    const calls: string[] = [];
    renderWithProviders(<UploadProbe calls={calls} />, ctx);

    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(headers).toEqual([A])); // in flight under A
    expect(screen.getByText("status: pending")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(ctx.sessionStore.get()).toBe(B);
    expect(screen.getByText("status: idle")).toBeInTheDocument(); // A's pending state is not shown in B
    await act(() => delay(250)); // well past A's 150 ms response

    expect(calls).toEqual([]);
    expect(cacheKeys(ctx)).toEqual([]);
    expect(ctx.queryClient.getQueryData(["session", A, "resumes"])).toBeUndefined();
    expect(screen.queryByText(/Uploaded:/)).not.toBeInTheDocument();
    expect(screen.getByText("status: idle")).toBeInTheDocument();
  });

  it("drops a late failure from the previous session: no onError, no error shown", async () => {
    const ctx = createTestContext();
    const A = ctx.sessionStore.get();
    serveUploads(A, [], true);
    const calls: string[] = [];
    renderWithProviders(<UploadProbe calls={calls} />, ctx);

    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await act(() => delay(250));

    expect(calls).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a mutation started after the switch uses the new session", async () => {
    const ctx = createTestContext();
    const A = ctx.sessionStore.get();
    const headers: (string | null)[] = [];
    serveUploads(A, headers);
    const calls: string[] = [];
    renderWithProviders(<UploadProbe calls={calls} />, ctx);

    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));

    expect(await screen.findByText("Uploaded: resume-of-B")).toBeInTheDocument();
    await act(() => delay(250)); // let A's late response arrive too
    expect(headers).toEqual([A, B]);
    expect(calls).toEqual([`success:${B}`, `settled:${B}`]);
    expect(cacheKeys(ctx)).toEqual([["session", B, "resumes"]]);
    expect(screen.getByText("Uploaded: resume-of-B")).toBeInTheDocument();
  });
});
