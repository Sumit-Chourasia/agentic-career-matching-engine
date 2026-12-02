// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { MessageOut } from "../../api/types";
import { hasOlder, mergeMessages, messageLength, toTurns } from "./history";

const msg = (seq: number, more: Partial<MessageOut> = {}): MessageOut => ({
  id: seq,
  seq,
  turn: 1,
  role: "user",
  content: `m${seq}`,
  tool_calls: null,
  created_at: "",
  ...more,
});
const seqs = (list: MessageOut[]) => list.map((m) => m.seq);

describe("mergeMessages", () => {
  it("joins pages without duplicates, newer information wins", () => {
    const merged = mergeMessages([msg(1), msg(2, { content: "old" })], [msg(2, { content: "new" }), msg(3)]);
    expect(seqs(merged)).toEqual([1, 2, 3]);
    expect(merged[1]?.content).toBe("new");
  });

  it("never leaves a hole: keeps only the unbroken newest part", () => {
    expect(seqs(mergeMessages([msg(1), msg(2)], [msg(5), msg(6)]))).toEqual([5, 6]);
    expect(mergeMessages([], [])).toEqual([]);
  });

  it("knows whether older messages exist", () => {
    expect([hasOlder([]), hasOlder([msg(1)]), hasOlder([msg(2)])]).toEqual([false, false, true]);
  });
});

describe("toTurns", () => {
  const record = (name: string, result: unknown, more = {}) => ({ name, ok: true, summary: "s", args: {}, result, ...more });
  const toolMsg = (...calls: object[]) => msg(2, { role: "tool", content: null, tool_calls: calls as never });

  it("skips unreadable records instead of crashing", () => {
    const [turn] = toTurns([msg(1), toolMsg({ nonsense: true }, record("search_jobs", "not an object"))]);
    expect(turn?.jobs).toEqual([]);
    expect(turn?.items.map((i) => i.kind)).toEqual(["user", "tools"]);
  });

  it("shows a match score only if the search was ranked for a resume, and each job once", () => {
    const results = [{ job_id: 7, title: "T", company: "C", match_score: 80 }];
    const search = (ranked: boolean) => toolMsg(record("search_jobs", { ranked_against_resume: ranked, results }));
    expect(toTurns([search(false)])[0]?.jobs).toEqual([{ jobId: 7, title: "T", company: "C", score: null }]);
    const gap = record("get_skill_gap", { job_id: 7, job_title: "T", company: "C" });
    const both = toTurns([msg(1, { role: "tool", tool_calls: [record("search_jobs", { ranked_against_resume: true, results }), gap] as never })]);
    expect(both[0]?.jobs).toEqual([{ jobId: 7, title: "T", company: "C", score: 80 }]);
  });

  it("ignores results of failed calls", () => {
    expect(toTurns([toolMsg(record("get_skill_gap", { job_id: 1, job_title: "T", company: "C" }, { ok: false }))])[0]?.jobs).toEqual([]);
  });

  it("shows a repeated draft once", () => {
    const draft = record("draft_outreach", {
      job_id: 1, job_title: "T", company: "C", message_type: "linkedin", subject: null, body: "Hello",
      missing_information: [], removed_claims: [], source: "llm", status: "draft_not_sent",
    });
    expect(toTurns([toolMsg(draft, draft)])[0]?.items.filter((i) => i.kind === "draft")).toHaveLength(1);
  });
});

describe("messageLength", () => {
  it("counts like Python and ignores outer spaces", () => {
    expect([messageLength("  ab "), messageLength("😀"), messageLength("   ")]).toEqual([2, 1, 0]);
  });
});
