import { setupServer } from "msw/node";

/** Test-only HTTP mock server. Handlers are added per test with server.use(...). */
export const server = setupServer();

/** Fake origin used by tests; never a real backend. */
export const TEST_API = "http://api.test";
