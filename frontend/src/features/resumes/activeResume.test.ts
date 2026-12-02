// @vitest-environment node
import type { UseQueryResult } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import type { ResumeOut } from "../../api/types";
import { resumeFixture } from "../../test/fixtures";
import { resolveActiveResume } from "./activeResume";

const NEWEST = resumeFixture({ id: "r-new", filename: "new.pdf" });
const OLDER = resumeFixture({ id: "r-old", filename: "old.pdf" });

/** Only the fields resolveActiveResume reads. */
function query(state: { isPending?: boolean; isError?: boolean; data?: ResumeOut[] }): UseQueryResult<ResumeOut[]> {
  return { isPending: false, isError: false, data: undefined, ...state } as unknown as UseQueryResult<ResumeOut[]>;
}

describe("resolveActiveResume", () => {
  it("defaults to the newest resume", () => {
    expect(resolveActiveResume(query({ data: [NEWEST, OLDER] }), null)).toEqual({ status: "ready", resume: NEWEST, isNewest: true });
  });

  it("uses the selection when the current list contains it", () => {
    expect(resolveActiveResume(query({ data: [NEWEST, OLDER] }), "r-old")).toEqual({ status: "ready", resume: OLDER, isNewest: false });
  });

  it("falls back to the newest for an id the list does not contain (deleted, or another session's)", () => {
    expect(resolveActiveResume(query({ data: [NEWEST, OLDER] }), "someone-elses-id")).toEqual({
      status: "ready",
      resume: NEWEST,
      isNewest: true,
    });
  });

  it("reports none, loading and error", () => {
    expect(resolveActiveResume(query({ data: [] }), "r-old")).toEqual({ status: "none" });
    expect(resolveActiveResume(query({ isPending: true }), null)).toEqual({ status: "loading" });
    expect(resolveActiveResume(query({ isError: true }), null)).toEqual({ status: "error" });
  });
});
