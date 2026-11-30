import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";

import { server } from "./server";

// jsdom has no ResizeObserver; Radix positioning (tooltips) needs one to exist. Layout is not
// computed in jsdom anyway, so a no-op is accurate. Browsers provide the real one.
if (typeof window !== "undefined" && typeof window.ResizeObserver === "undefined") {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// Any request without a matching handler fails the test: nothing reaches a real network.
// MSW 3 option (default is only "warn").
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  // DOM-only cleanup; some files (e.g. the API client) run in the node environment.
  if (typeof window !== "undefined") {
    cleanup();
    window.localStorage.clear();
  }
});
afterAll(() => server.close());
