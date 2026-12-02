/**
 * An in-memory stand-in for the backend's resume API, for integration tests (MSW). It mirrors
 * the real rules (backend/app/api/routes/resumes.py and services/resume_service.py):
 *   - data is kept per X-Session-ID; no valid header -> 401
 *   - another session's (or an unknown) resume id -> 404 "resume not found"
 *   - GET /matches with no saved run -> 404; GET /profile without an extracted profile -> 409
 *   - upload / extract / embedding answer with the STORED resume record, and the stored list is
 *     updated, so a later GET /resumes reflects the change (as the real database would)
 *   - DELETE removes the resume with its profile and saved matches (the real FK CASCADE) -> 204
 * Tests configure each outcome explicitly; nothing here invents data on its own.
 */
import { screen, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";

import type { MatchResponse, ProfileResponse, ResumeOut } from "../api/types";
import { routes } from "../app/router";
import { healthFixture } from "./fixtures";
import { server, TEST_API } from "./server";
import { createTestContext, renderWithProviders } from "./utils";

/** An error the fake backend should answer with (detail as the real API shapes it). */
export interface FakeError {
  status: number;
  detail: string | { code: string; message: string };
}

export interface FakeSession {
  resumes: ResumeOut[];
  profiles?: Record<string, ProfileResponse>;
  matches?: Record<string, MatchResponse>;
  /** POST /resumes/{id}/match outcome. */
  generate?: MatchResponse | FakeError;
  /** POST /resumes/upload outcome: the stored record (added to `resumes`), or an error (nothing stored). */
  upload?: ResumeOut | FakeError;
  /** POST /resumes/{id}/extract outcome: the updated record (replaces the stored one), or an error. */
  extract?: ResumeOut | FakeError;
  /** POST /resumes/{id}/embedding outcome: the updated record (replaces the stored one), or an error. */
  embed?: ResumeOut | FakeError;
  /** DELETE /resumes/{id} failure to simulate; by default the delete succeeds (204). */
  deleteError?: FakeError;
  /** Server processing time for upload / extract / embedding / delete, in ms. */
  processingMs?: number;
}

export interface LoggedRequest {
  method: string;
  path: string;
  session: string | null;
  body?: unknown;
}

function isError(value: object): value is FakeError {
  return "status" in value && typeof (value as { status: unknown }).status === "number";
}

export function fakeBackend(sessions: Record<string, FakeSession>) {
  const log: LoggedRequest[] = [];
  const record = (request: Request, body?: unknown) => {
    const entry: LoggedRequest = {
      method: request.method,
      path: new URL(request.url).pathname,
      session: request.headers.get("X-Session-ID"),
    };
    if (body !== undefined) entry.body = body;
    log.push(entry);
    return entry.session;
  };
  const sessionOf = (sid: string | null) => (sid ? sessions[sid] : undefined);
  const ownedResume = (sid: string | null, id: string) => sessionOf(sid)?.resumes.find((r) => r.id === id);
  const unauthorized = () => HttpResponse.json({ detail: "missing or malformed X-Session-ID header" }, { status: 401 });
  const notFound = (detail: string) => HttpResponse.json({ detail }, { status: 404 });
  const errorResponse = (e: FakeError) => HttpResponse.json({ detail: e.detail }, { status: e.status });
  const replaceStored = (session: FakeSession, updated: ResumeOut) => {
    session.resumes = session.resumes.map((r) => (r.id === updated.id ? updated : r));
  };

  server.use(
    http.get(`${TEST_API}/health`, ({ request }) => {
      record(request);
      return HttpResponse.json(healthFixture());
    }),
    http.get(`${TEST_API}/resumes`, ({ request }) => {
      const sid = record(request);
      if (!sid) return unauthorized();
      return HttpResponse.json(sessions[sid]?.resumes ?? []);
    }),
    http.get(`${TEST_API}/resumes/:id/profile`, ({ request, params }) => {
      const sid = record(request);
      const resume = ownedResume(sid, String(params.id));
      if (!resume) return notFound("resume not found");
      const profile = sessionOf(sid)?.profiles?.[resume.id];
      if (!profile) return HttpResponse.json({ detail: "resume profile not available" }, { status: 409 });
      return HttpResponse.json(profile);
    }),
    http.get(`${TEST_API}/resumes/:id/matches`, ({ request, params }) => {
      const sid = record(request);
      const resume = ownedResume(sid, String(params.id));
      if (!resume) return notFound("resume not found");
      const matches = sessionOf(sid)?.matches?.[resume.id];
      return matches ? HttpResponse.json(matches) : notFound("no matches computed yet; POST /resumes/{id}/match first");
    }),
    http.post(`${TEST_API}/resumes/:id/match`, async ({ request, params }) => {
      const sid = record(request, await request.json());
      const resume = ownedResume(sid, String(params.id));
      if (!resume) return notFound("resume not found");
      const outcome = sessionOf(sid)?.generate;
      if (!outcome) throw new Error("test did not configure POST /match");
      return isError(outcome) ? errorResponse(outcome) : HttpResponse.json(outcome);
    }),
    // The multipart body is NOT read here: under jsdom that hangs (see test/utils.tsx sentFiles).
    http.post(`${TEST_API}/resumes/upload`, async ({ request }) => {
      const sid = record(request, { contentType: request.headers.get("Content-Type") });
      const session = sessionOf(sid);
      if (!sid) return unauthorized();
      if (!session?.upload) throw new Error("test did not configure POST /resumes/upload");
      await delay(session.processingMs ?? 0);
      const outcome = session.upload;
      if (isError(outcome)) return errorResponse(outcome);
      session.resumes = [outcome, ...session.resumes]; // newest first, like the real list
      return HttpResponse.json(outcome, { status: 201 });
    }),
    http.post(`${TEST_API}/resumes/:id/extract`, async ({ request, params }) => {
      const sid = record(request);
      const session = sessionOf(sid);
      if (!session || !ownedResume(sid, String(params.id))) return notFound("resume not found");
      if (!session.extract) throw new Error("test did not configure POST /extract");
      await delay(session.processingMs ?? 0);
      if (isError(session.extract)) return errorResponse(session.extract);
      replaceStored(session, session.extract);
      return HttpResponse.json(session.extract);
    }),
    http.delete(`${TEST_API}/resumes/:id`, async ({ request, params }) => {
      const sid = record(request);
      const session = sessionOf(sid);
      const id = String(params.id);
      if (!session || !ownedResume(sid, id)) return notFound("resume not found");
      await delay(session.processingMs ?? 0);
      if (session.deleteError) return errorResponse(session.deleteError);
      session.resumes = session.resumes.filter((r) => r.id !== id);
      delete session.profiles?.[id];
      delete session.matches?.[id];
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${TEST_API}/resumes/:id/embedding`, async ({ request, params }) => {
      const sid = record(request);
      const session = sessionOf(sid);
      if (!session || !ownedResume(sid, String(params.id))) return notFound("resume not found");
      if (!session.embed) throw new Error("test did not configure POST /embedding");
      await delay(session.processingMs ?? 0);
      if (isError(session.embed)) return errorResponse(session.embed);
      replaceStored(session, session.embed);
      return HttpResponse.json(session.embed);
    }),
  );
  return log;
}

/** Renders the whole app (shell + routes) at `path`. `setup` receives the generated session id. */
export function renderDashboard(
  setup: (sessionA: string) => Record<string, FakeSession>,
  /** Handlers that take precedence over the fake backend, installed BEFORE the first render. */
  overrides: Parameters<typeof server.use> = [],
  path = "/",
) {
  const ctx = createTestContext();
  const sessionA = ctx.sessionStore.get();
  const sessions = setup(sessionA);
  const log = fakeBackend(sessions);
  server.use(...overrides);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  renderWithProviders(<RouterProvider router={router} />, ctx);
  return { ...ctx, sessionA, sessions, log };
}

export const section = (name: string) => screen.getByRole("region", { name });

/** The dashboard's active-resume block (the resume list repeats filenames and badges). */
export const findActiveResume = () => within(section("Your resume")).findByRole("group", { name: "Active resume" });

export const requested = (log: LoggedRequest[], method: string, pathPart: string) =>
  log.filter((r) => r.method === method && r.path.includes(pathPart));

/** Matches an element by its full text, across child elements (e.g. "Match score 82/100"). */
export const byFullText = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === "P" && el.textContent === text;
