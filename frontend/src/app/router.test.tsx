import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { describe, expect, it } from "vitest";

import { server, TEST_API } from "../test/server";
import { createTestContext, renderWithProviders } from "../test/utils";
import { routes } from "./router";

function renderAt(path: string) {
  server.use(
    http.get(`${TEST_API}/resumes`, () => HttpResponse.json([])), // the dashboard loads this session's resumes
    http.get(`${TEST_API}/health`, () =>
      HttpResponse.json({
        status: "ok",
        database: { ok: true, pgvector: "0.8.7", jobs: 220, error: null, latency_ms: 3 },
        llm_configured: false,
        chat_model: "gemini-3.8-flash",
        embedding_model: "gemini-embedding-001",
      }),
    ),
  );
  const ctx = createTestContext();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return { ...renderWithProviders(<RouterProvider router={router} />, ctx), router };
}

describe("app shell", () => {
  it("renders the layout, live status and dashboard placeholder", async () => {
    renderAt("/");
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(await screen.findByText("System status")).toBeInTheDocument();
    expect(screen.getAllByText("AI features not configured").length).toBeGreaterThan(0);
    expect(screen.getByText(/synthetic and do not represent real vacancies/)).toBeInTheDocument();
  });

  it("renders a not-found page for unknown routes", () => {
    renderAt("/does-not-exist");
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });

  it("opens the session dialog, rejects a bad key and never shows the full key", async () => {
    const { sessionStore } = renderAt("/");
    await userEvent.click(screen.getByRole("button", { name: /session/i }));
    expect(screen.getByRole("dialog", { name: "Your session" })).toBeInTheDocument();
    expect(screen.getByText(/This is not an account/)).toBeInTheDocument();
    expect(screen.queryByText(sessionStore.get())).not.toBeInTheDocument(); // masked

    await userEvent.type(screen.getByLabelText("Continue an existing session"), "bad key");
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/16-64 characters/);
  });
});
