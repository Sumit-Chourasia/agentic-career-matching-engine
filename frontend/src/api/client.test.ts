// @vitest-environment node
// The client is DOM-free; Node's native fetch/FormData/File/AbortController follow the same
// WHATWG specs as browsers (jsdom's FormData is not understood by Node's fetch).
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server, TEST_API } from "../test/server";
import { createApiClient } from "./client";
import { ApiError } from "./errors";

const SESSION = "TestSessionKey_0123456789abcdef";

function client(overrides: Partial<Parameters<typeof createApiClient>[0]> = {}) {
  return createApiClient({ baseUrl: TEST_API, getSessionId: () => SESSION, retryDelaysMs: [0, 0], ...overrides });
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected the request to fail");
}

describe("session header", () => {
  it("attaches X-Session-ID to session-scoped requests", async () => {
    let seen: string | null = null;
    server.use(
      http.get(`${TEST_API}/resumes`, ({ request }) => {
        seen = request.headers.get("X-Session-ID");
        return HttpResponse.json([]);
      }),
    );
    await client().request("/resumes");
    expect(seen).toBe(SESSION);
  });

  it("omits the header for public calls and reads the CURRENT session on every request", async () => {
    const seen: (string | null)[] = [];
    server.use(
      http.get(`${TEST_API}/health`, ({ request }) => {
        seen.push(request.headers.get("X-Session-ID"));
        return HttpResponse.json({});
      }),
      http.get(`${TEST_API}/resumes`, ({ request }) => {
        seen.push(request.headers.get("X-Session-ID"));
        return HttpResponse.json([]);
      }),
    );
    let current = "FirstSessionKey_0123456789";
    const api = client({ getSessionId: () => current });
    await api.request("/health", { session: false });
    await api.request("/resumes");
    current = "SecondSessionKey_012345678";
    await api.request("/resumes");
    expect(seen).toEqual([null, "FirstSessionKey_0123456789", "SecondSessionKey_012345678"]);
  });
});

describe("request encoding", () => {
  it("sends JSON with Content-Type and serialises query parameters", async () => {
    let contentType: string | null = null;
    let body: unknown = null;
    let url = "";
    server.use(
      http.post(`${TEST_API}/jobs/search`, async ({ request }) => {
        contentType = request.headers.get("Content-Type");
        body = await request.json();
        url = request.url;
        return HttpResponse.json({ ok: true });
      }),
    );
    await client().request("/jobs/search", {
      method: "POST",
      json: { query: "python" },
      query: { page: 2, skip: undefined, none: null },
    });
    expect(contentType).toBe("application/json");
    expect(body).toEqual({ query: "python" });
    expect(new URL(url).search).toBe("?page=2");
  });

  it("sends FormData as multipart without a hand-written Content-Type", async () => {
    let contentType = "";
    let fileName: string | null = null;
    server.use(
      http.post(`${TEST_API}/resumes/upload`, async ({ request }) => {
        contentType = request.headers.get("Content-Type") ?? "";
        const form = await request.formData();
        const file = form.get("file");
        fileName = file instanceof File ? file.name : null;
        return HttpResponse.json({ id: "r1" }, { status: 201 });
      }),
    );
    const form = new FormData();
    form.append("file", new File(["Python developer"], "cv.txt", { type: "text/plain" }));
    await client().request("/resumes/upload", { method: "POST", formData: form });
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/); // boundary added by the runtime
    expect(fileName).toBe("cv.txt");
  });
});

describe("responses", () => {
  it("parses JSON and returns undefined for 204", async () => {
    server.use(
      http.get(`${TEST_API}/jobs/1`, () => HttpResponse.json({ id: 1 })),
      http.delete(`${TEST_API}/resumes/r1`, () => new HttpResponse(null, { status: 204 })),
    );
    await expect(client().request("/jobs/1")).resolves.toEqual({ id: 1 });
    await expect(client().request("/resumes/r1", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("reports an unreadable success body instead of crashing", async () => {
    server.use(http.get(`${TEST_API}/jobs/1`, () => new HttpResponse("<html>oops", { status: 200 })));
    const err = await captureError(client().request("/jobs/1"));
    expect(err.kind).toBe("invalid_response");
  });

  it("captures X-Request-ID on errors", async () => {
    server.use(
      http.get(`${TEST_API}/jobs/1`, () =>
        HttpResponse.json({ detail: "job not found" }, { status: 404, headers: { "X-Request-ID": "abc123def456" } }),
      ),
    );
    const err = await captureError(client().request("/jobs/1"));
    expect(err).toMatchObject({ kind: "http", status: 404, message: "job not found", requestId: "abc123def456" });
  });
});

describe("retries", () => {
  it("retries GET on 5xx and network failures, then succeeds", async () => {
    let calls = 0;
    server.use(
      http.get(`${TEST_API}/resumes`, () => {
        calls += 1;
        if (calls === 1) return HttpResponse.json({ detail: "internal server error", request_id: "x" }, { status: 503 });
        if (calls === 2) return HttpResponse.error();
        return HttpResponse.json([{ id: "r1" }]);
      }),
    );
    await expect(client().request("/resumes")).resolves.toEqual([{ id: "r1" }]);
    expect(calls).toBe(3);
  });

  it("gives up after the configured GET retries", async () => {
    let calls = 0;
    server.use(
      http.get(`${TEST_API}/resumes`, () => {
        calls += 1;
        return HttpResponse.json({ detail: "x" }, { status: 502 });
      }),
    );
    const err = await captureError(client().request("/resumes"));
    expect(err.status).toBe(502);
    expect(calls).toBe(3); // 1 attempt + 2 retries
  });

  it("does not retry GET on client errors", async () => {
    let calls = 0;
    server.use(
      http.get(`${TEST_API}/resumes/r1`, () => {
        calls += 1;
        return HttpResponse.json({ detail: "resume not found" }, { status: 404 });
      }),
    );
    await captureError(client().request("/resumes/r1"));
    expect(calls).toBe(1);
  });

  it.each(["POST", "DELETE"] as const)("never retries %s, even on 5xx or network failure", async (method) => {
    let calls = 0;
    const handler = () => {
      calls += 1;
      return calls === 1 ? HttpResponse.json({ detail: "x" }, { status: 503 }) : HttpResponse.error();
    };
    server.use(http.post(`${TEST_API}/agent/chat`, handler), http.delete(`${TEST_API}/agent/chat`, handler));
    const err = await captureError(client().request("/agent/chat", { method, json: method === "POST" ? {} : undefined }));
    expect(err.status).toBe(503);
    expect(calls).toBe(1);
  });
});

describe("timeouts and cancellation", () => {
  it("aborts a slow request with a timeout error", async () => {
    server.use(
      http.post(`${TEST_API}/agent/chat`, async () => {
        await delay(200);
        return HttpResponse.json({});
      }),
    );
    const err = await captureError(client().request("/agent/chat", { method: "POST", json: {}, timeoutMs: 20 }));
    expect(err.kind).toBe("timeout");
  });

  it("honours a caller's AbortSignal and does not retry a cancelled GET", async () => {
    let calls = 0;
    server.use(
      http.get(`${TEST_API}/resumes`, async () => {
        calls += 1;
        await delay(200);
        return HttpResponse.json([]);
      }),
    );
    const controller = new AbortController();
    const pending = client().request("/resumes", { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const err = await captureError(pending);
    expect(err.kind).toBe("aborted");
    expect(calls).toBe(1);
  });
});

describe("session identity across retries (session-switch safety)", () => {
  it("a GET retried after a session switch keeps the ORIGINAL session id", async () => {
    let current = "OriginalSession_0123456789";
    const seen: (string | null)[] = [];
    server.use(
      http.get(`${TEST_API}/resumes`, ({ request }) => {
        seen.push(request.headers.get("X-Session-ID"));
        if (seen.length === 1) {
          current = "SwitchedSession_0123456789"; // user switches while the first attempt fails
          return HttpResponse.json({ detail: "busy" }, { status: 503 });
        }
        return HttpResponse.json([]);
      }),
    );
    const api = client({ getSessionId: () => current });
    await api.request("/resumes");
    expect(seen).toEqual(["OriginalSession_0123456789", "OriginalSession_0123456789"]);
    expect(current).toBe("SwitchedSession_0123456789"); // the switch did happen
  });

  it("an explicit sessionId (from a query key) wins over the store's current id", async () => {
    let seen: string | null = null;
    server.use(
      http.get(`${TEST_API}/resumes`, ({ request }) => {
        seen = request.headers.get("X-Session-ID");
        return HttpResponse.json([]);
      }),
    );
    await client({ getSessionId: () => "StoreSession_0123456789ab" }).request("/resumes", {
      sessionId: "KeySession_0123456789abcd",
    });
    expect(seen).toBe("KeySession_0123456789abcd");
  });

  it("public requests never carry a session id, even when one is passed or retried", async () => {
    const seen: (string | null)[] = [];
    server.use(
      http.get(`${TEST_API}/health`, ({ request }) => {
        seen.push(request.headers.get("X-Session-ID"));
        return seen.length === 1 ? HttpResponse.error() : HttpResponse.json({});
      }),
    );
    let reads = 0;
    const api = client({
      getSessionId: () => {
        reads += 1;
        return "ShouldNotBeSent_0123456789";
      },
    });
    await api.request("/health", { session: false, sessionId: "AlsoIgnored_0123456789abc" });
    expect(seen).toEqual([null, null]);
    expect(reads).toBe(0); // the store is not even consulted for public calls
  });
});
