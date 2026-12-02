import { z } from "zod";

import type { MessageOut, OutreachDraft } from "../../api/types";

/*
 * Saved messages -> what the chat shows. The backend types tool records as free-form JSON, so they
 * are checked here before use. A record that does not fit is shown as far as it can be, or left out.
 */

const toolRecord = z.object({
  call_id: z.string().nullish(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()).catch({}),
  ok: z.boolean(),
  error: z.string().nullish(),
  summary: z.string().catch(""),
  result: z.unknown(),
});
export type ToolRecord = z.infer<typeof toolRecord>;

const searchResult = z.object({
  ranked_against_resume: z.boolean().catch(false),
  results: z.array(
    z.object({ job_id: z.number(), title: z.string(), company: z.string(), match_score: z.number().nullish().catch(null) }),
  ),
});

/** Skill-gap and draft results both name their job like this. */
const jobResult = z.object({ job_id: z.number(), job_title: z.string(), company: z.string() });

const draftResult = z.object({
  job_id: z.number(),
  job_title: z.string(),
  company: z.string(),
  message_type: z.enum(["linkedin", "email"]),
  subject: z.string().nullable(),
  body: z.string(),
  missing_information: z.array(z.string()),
  removed_claims: z.array(z.string()),
  source: z.enum(["llm", "template"]),
  status: z.literal("draft_not_sent"),
});
export type ChatDraft = z.infer<typeof draftResult> &
  Pick<OutreachDraft, "message_type" | "subject" | "body" | "missing_information" | "removed_claims" | "source">;

export interface JobLink {
  jobId: number;
  title: string;
  company: string;
  /** Only when the search was ranked for a resume: otherwise the number is not a match with the user. */
  score: number | null;
}

export type TurnItem =
  | { kind: "user" | "assistant"; id: number; text: string }
  | { kind: "tools"; id: number; records: ToolRecord[] }
  | { kind: "draft"; id: string; draft: ChatDraft };

export interface Turn {
  turn: number;
  items: TurnItem[];
  jobs: JobLink[];
}

function jobLinks(record: ToolRecord): JobLink[] {
  if (!record.ok) return [];
  if (record.name === "search_jobs") {
    const search = searchResult.safeParse(record.result);
    if (!search.success) return [];
    return search.data.results.map((r) => ({
      jobId: r.job_id,
      title: r.title,
      company: r.company,
      score: search.data.ranked_against_resume ? (r.match_score ?? null) : null,
    }));
  }
  const job = jobResult.safeParse(record.result);
  return job.success
    ? [{ jobId: job.data.job_id, title: job.data.job_title, company: job.data.company, score: null }]
    : [];
}

/** Groups messages by turn (one question and everything done to answer it), oldest first. */
export function toTurns(messages: readonly MessageOut[]): Turn[] {
  const turns = new Map<number, Turn & { seen: Set<string> }>();
  for (const m of messages) {
    let turn = turns.get(m.turn);
    if (!turn) {
      turn = { turn: m.turn, items: [], jobs: [], seen: new Set() };
      turns.set(m.turn, turn);
    }
    if (m.role === "tool") {
      const records = (m.tool_calls ?? []).flatMap((raw) => {
        const parsed = toolRecord.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      });
      if (records.length > 0) turn.items.push({ kind: "tools", id: m.id, records });
      records.forEach((record, i) => {
        for (const link of jobLinks(record)) {
          if (!turn.jobs.some((j) => j.jobId === link.jobId)) turn.jobs.push(link);
        }
        if (record.name !== "draft_outreach" || !record.ok) return;
        const draft = draftResult.safeParse(record.result);
        // The backend repeats a cached result if the AI makes the same call twice: show it once.
        if (!draft.success || turn.seen.has(draft.data.body)) return;
        turn.seen.add(draft.data.body);
        turn.items.push({ kind: "draft", id: `${m.id}-${i}`, draft: draft.data });
      });
    } else if (m.content) {
      turn.items.push({ kind: m.role, id: m.id, text: m.content });
    }
  }
  return [...turns.values()].map(({ turn, items, jobs }) => ({ turn, items, jobs }));
}

/**
 * Joins message pages by their number (seq counts up by one). Only the unbroken run that ends with
 * the newest message is kept, so a hidden hole can never appear in the middle of a chat; anything
 * before a hole can be loaded again with "Load older messages".
 */
export function mergeMessages(a: readonly MessageOut[], b: readonly MessageOut[]): MessageOut[] {
  const bySeq = new Map<number, MessageOut>();
  for (const m of [...a, ...b]) bySeq.set(m.seq, m); // b is newer information
  const sorted = [...bySeq.values()].sort((x, y) => x.seq - y.seq);
  let start = sorted.length - 1;
  while (start > 0 && sorted[start - 1]?.seq === (sorted[start]?.seq ?? 0) - 1) start -= 1;
  return start < 0 ? [] : sorted.slice(start);
}

/** Message numbers start at 1. */
export function hasOlder(messages: readonly MessageOut[]): boolean {
  return (messages[0]?.seq ?? 1) > 1;
}

export const MAX_MESSAGE_CHARS = 4000;

/** Counts characters the way the backend (Python) does: an emoji is one, not two. */
export function messageLength(text: string): number {
  return [...text.trim()].length;
}
