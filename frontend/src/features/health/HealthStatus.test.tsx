import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { HealthResponse } from "../../api/types";
import { server, TEST_API } from "../../test/server";
import { renderWithProviders } from "../../test/utils";
import { HealthStatus } from "./HealthStatus";

// Fixtures follow the generated HealthResponse type, so a backend schema change breaks them.
const healthy: HealthResponse = {
  status: "ok",
  database: { ok: true, pgvector: "0.8.7", jobs: 220, error: null, latency_ms: 4.2 },
  llm_configured: true,
  chat_model: "gemini-3.8-flash",
  embedding_model: "gemini-embedding-001",
};

function respond(body: HealthResponse, status = 200) {
  server.use(http.get(`${TEST_API}/health`, () => HttpResponse.json(body, { status })));
}

describe("HealthStatus", () => {
  it("shows a loading state while the first check runs", async () => {
    server.use(
      http.get(`${TEST_API}/health`, async () => {
        await delay(50);
        return HttpResponse.json(healthy);
      }),
    );
    renderWithProviders(<HealthStatus />);
    expect(screen.getByText("Checking backend…")).toBeInTheDocument();
    expect(await screen.findByText("Backend online")).toBeInTheDocument();
  });

  it("reports a healthy backend with AI available, and sends no session header", async () => {
    let sessionHeader: string | null = "unset";
    server.use(
      http.get(`${TEST_API}/health`, ({ request }) => {
        sessionHeader = request.headers.get("X-Session-ID");
        return HttpResponse.json(healthy);
      }),
    );
    renderWithProviders(<HealthStatus variant="detailed" />);
    expect(await screen.findByText("Backend online")).toBeInTheDocument();
    expect(screen.getByText("AI features available")).toBeInTheDocument();
    expect(screen.getByText(/220 jobs indexed/)).toBeInTheDocument();
    expect(screen.getByText(/Last successful check:/)).toBeInTheDocument();
    expect(sessionHeader).toBeNull();
  });

  it("treats a missing AI key as a configuration state, not an outage", async () => {
    respond({ ...healthy, llm_configured: false });
    renderWithProviders(<HealthStatus variant="detailed" />);
    expect(await screen.findByText("Backend online")).toBeInTheDocument();
    expect(screen.getByText("AI features not configured")).toBeInTheDocument();
    expect(screen.getByText(/search uses keyword relevance/)).toBeInTheDocument();
    expect(screen.queryByText(/unreachable/i)).not.toBeInTheDocument();
  });

  it("shows a database outage reported by a reachable backend (HTTP 503 with a health body)", async () => {
    respond(
      { ...healthy, status: "degraded", database: { ok: false, pgvector: null, jobs: null, error: "OperationalError", latency_ms: 1 } },
      503,
    );
    renderWithProviders(<HealthStatus variant="detailed" />);
    expect(await screen.findByText("Backend reachable, database unavailable")).toBeInTheDocument();
    expect(screen.getByText("OperationalError")).toBeInTheDocument();
  });

  it("shows an unreachable backend and recovers on retry", async () => {
    server.use(http.get(`${TEST_API}/health`, () => HttpResponse.error()));
    renderWithProviders(<HealthStatus variant="detailed" />);
    expect(await screen.findByText("Backend unreachable")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Could not reach the server/);

    respond(healthy);
    await userEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(screen.getByText("Backend online")).toBeInTheDocument());
  });

  it("shows unexpected server errors with their reference id", async () => {
    server.use(
      http.get(`${TEST_API}/health`, () =>
        HttpResponse.json(
          { detail: "internal server error", request_id: "abc123def456" },
          { status: 500, headers: { "X-Request-ID": "abc123def456" } },
        ),
      ),
    );
    renderWithProviders(<HealthStatus variant="detailed" />);
    expect(await screen.findByText("Backend error (HTTP 500)")).toBeInTheDocument();
    expect(screen.getByText("Reference: abc123def456")).toBeInTheDocument();
  });
});
