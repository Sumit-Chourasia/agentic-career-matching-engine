import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect, useState } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSession } from "../session/SessionProvider";
import { server, TEST_API } from "../test/server";
import { createTestContext, renderWithProviders } from "../test/utils";
import { AppShell } from "./AppShell";

const B = "SessionB_switched_target_01";

/** A page with local state, standing in for a future feature page with a half-filled form. */
function DraftPage({ mounts }: { mounts: string[] }) {
  const { sessionId, replaceSession } = useSession();
  const [draft, setDraft] = useState("");
  useEffect(() => {
    mounts.push(sessionId);
  }, [mounts, sessionId]);
  return (
    <div>
      <h1>Dashboard</h1>
      <input aria-label="Draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button type="button" onClick={() => replaceSession(B)}>
        Switch
      </button>
    </div>
  );
}

function renderShell(mounts: string[] = []) {
  server.use(
    http.get(`${TEST_API}/health`, () =>
      HttpResponse.json({
        status: "ok",
        database: { ok: true, pgvector: "0.8.7", jobs: 220, error: null, latency_ms: 3 },
        llm_configured: true,
        chat_model: "gemini-3.8-flash",
        embedding_model: "gemini-embedding-001",
      }),
    ),
  );
  const ctx = createTestContext();
  const router = createMemoryRouter(
    [{ path: "/", element: <AppShell />, children: [{ index: true, element: <DraftPage mounts={mounts} /> }] }],
    { initialEntries: ["/"] },
  );
  return { ...renderWithProviders(<RouterProvider router={router} />, ctx), router };
}

/** Controllable matchMedia (jsdom has none) to simulate crossing the md breakpoint. */
function installMatchMedia(initiallyDesktop: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: initiallyDesktop,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  vi.stubGlobal("matchMedia", () => mql);
  return {
    resize(desktop: boolean) {
      mql.matches = desktop;
      listeners.forEach((fn) => fn());
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AppShell", () => {
  it("has a skip link to the focusable main landmark", async () => {
    renderShell();
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip).toHaveAttribute("href", "#main");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main");
    expect(main).toHaveAttribute("tabindex", "-1");
    await userEvent.tab();
    expect(skip).toHaveFocus(); // first stop for keyboard users
  });

  it("marks the current page in the desktop navigation", () => {
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  });

  it("shows live backend status and the synthetic-data notice", async () => {
    renderShell();
    expect(await screen.findByText("Backend online")).toBeInTheDocument();
    expect(screen.getByText("AI features available")).toBeInTheDocument();
    expect(screen.getByText(/synthetic and do not represent real vacancies/)).toBeInTheDocument();
  });

  it("opens the mobile navigation drawer and closes it when a link is chosen", async () => {
    renderShell();
    const menu = screen.getByRole("button", { name: "Open navigation" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(menu);

    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    expect(menu).toHaveAttribute("aria-expanded", "true");
    const nav = within(drawer).getByRole("navigation", { name: "Main" });
    await userEvent.click(within(nav).getByRole("link", { name: "Dashboard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(menu).toHaveFocus();
  });

  it("closes the drawer with Escape", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Navigation" })).not.toBeInTheDocument());
  });

  it("closes the drawer when the viewport grows to the desktop breakpoint", async () => {
    const media = installMatchMedia(false);
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(screen.getByRole("dialog", { name: "Navigation" })).toBeInTheDocument();

    act(() => media.resize(true));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Navigation" })).not.toBeInTheDocument());
  });

  it("remounts the page on a session switch, so no page state crosses sessions", async () => {
    const mounts: string[] = [];
    const { sessionStore } = renderShell(mounts);
    const A = sessionStore.get();
    await userEvent.type(screen.getByRole("textbox", { name: "Draft" }), "half-written cover letter");

    await userEvent.click(screen.getByRole("button", { name: "Switch" }));

    expect(sessionStore.get()).toBe(B);
    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue("");
    expect(mounts).toEqual([A, B]); // a fresh mount, not a re-render of the old page
  });
});
