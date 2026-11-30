// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { HEALTH_QUERY_KEY } from "../features/health/useHealth";
import { ALL_SESSION_QUERIES, publicQueryKey, sessionIdOf, sessionQueryKey } from "./queryKeys";

const A = "SessionAAAAAAAAAAAAAAAAA";
const B = "SessionBBBBBBBBBBBBBBBBB";

describe("query keys", () => {
  it("embeds the session id so distinct sessions get distinct keys", () => {
    expect(sessionQueryKey(A, "resumes")).toEqual(["session", A, "resumes"]);
    expect(sessionQueryKey(A, "resumes")).not.toEqual(sessionQueryKey(B, "resumes"));
    expect(sessionQueryKey(A, "resume", "r1")).toEqual(["session", A, "resume", "r1"]);
    expect(sessionIdOf(sessionQueryKey(B, "matches", { limit: 5 }))).toBe(B);
  });

  it("keeps public keys free of session ids", () => {
    expect(publicQueryKey("health")).toEqual(["public", "health"]);
    expect(HEALTH_QUERY_KEY).toEqual(["public", "health"]);
    expect(JSON.stringify(HEALTH_QUERY_KEY)).not.toMatch(/session/i);
  });

  it("separates cache entries per session and supports scope-wide filters", () => {
    const qc = new QueryClient();
    qc.setQueryData(sessionQueryKey(A, "resumes"), ["a-resume"]);
    qc.setQueryData(sessionQueryKey(B, "resumes"), ["b-resume"]);
    qc.setQueryData(publicQueryKey("health"), { status: "ok" });
    expect(qc.getQueryData(sessionQueryKey(A, "resumes"))).toEqual(["a-resume"]);
    expect(qc.getQueryData(sessionQueryKey(B, "resumes"))).toEqual(["b-resume"]);
    expect(qc.getQueryCache().findAll({ queryKey: ALL_SESSION_QUERIES })).toHaveLength(2);
    expect(qc.getQueryCache().findAll({ queryKey: ["session", A] })).toHaveLength(1);
  });
});
