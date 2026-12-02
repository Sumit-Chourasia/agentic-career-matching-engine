/**
 * MSW handlers for /agent, for integration tests. Like the real backend, conversations belong to a
 * session, GET …/{id} returns only the newest 200 rows, and a turn is saved as separate rows.
 */
import { http, HttpResponse } from "msw";

import type { AgentReply, ConversationDetail, MessageOut } from "../api/types";
import type { FakeError } from "./fakeBackend";
import { TEST_API } from "./server";

export type Row = Pick<MessageOut, "role"> & Partial<Pick<MessageOut, "content" | "tool_calls">>;
export interface FakeTurn {
  /** Rows saved after the user's message. */
  rows: Row[];
  reply?: Partial<AgentReply>;
}
interface SendBody {
  message: string;
  resume_id: string | null;
}
export interface AgentRequest {
  method: string;
  path: string;
  session: string | null;
  body?: unknown;
}

export type FakeConversation = Omit<ConversationDetail, "message_count">;

export function conversation(id: string, title: string | null, rows: Row[] = [], more: Partial<FakeConversation> = {}): FakeConversation {
  return {
    id,
    title,
    resume_id: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    messages: numbered(rows),
    ...more,
  };
}

/** A new turn starts at every user row. */
function numbered(rows: Row[], from = 0, turnFrom = 0): MessageOut[] {
  let turn = turnFrom;
  return rows.map((r, i) => {
    if (r.role === "user") turn += 1;
    const seq = from + i + 1;
    return { id: seq, seq, turn, role: r.role, content: r.content ?? null, tool_calls: r.tool_calls ?? null, created_at: "2026-12-01T10:00:00Z" };
  });
}

export function tool(name: string, result: object | null, more: Record<string, unknown> = {}): Row {
  return {
    role: "tool",
    tool_calls: [
      { call_id: "c1", name, args: {}, ok: result !== null, error: null, error_kind: null, summary: `${name} summary`, latency_ms: 1, iteration: 1, result, ...more },
    ],
  };
}

export interface FakeAgent {
  conversations: Record<string, FakeConversation[]>;
  answer?: (body: SendBody, conversationId: string | null) => FakeTurn | FakeError;
  /** Holds back answers to sent messages / deletes until resolved. */
  holdSend?: Promise<void>;
  holdDelete?: Promise<void>;
  deleteError?: FakeError;
}

export function fakeAgent(config: FakeAgent) {
  const log: AgentRequest[] = [];
  const of = (sid: string | null) => (sid ? (config.conversations[sid] ??= []) : []);
  const fail = (e: FakeError) => HttpResponse.json({ detail: e.detail }, { status: e.status });
  const missing = () => fail({ status: 404, detail: "conversation not found" });
  const record = (request: Request, body?: unknown) => {
    const session = request.headers.get("X-Session-ID");
    log.push({ method: request.method, path: new URL(request.url).pathname, session, ...(body === undefined ? {} : { body }) });
    return session;
  };
  const base = `${TEST_API}/agent/conversations`;
  let created = 0;

  async function handleTurn(sid: string | null, body: SendBody, id: string | null) {
    await config.holdSend;
    const outcome = config.answer?.(body, id);
    if (!outcome) throw new Error("test did not configure an answer");
    if ("status" in outcome) return fail(outcome);
    let conv = of(sid).find((c) => c.id === id);
    if (!conv) {
      created += 1;
      conv = conversation(`new-${created}`, body.message.slice(0, 80), [], { resume_id: body.resume_id });
      of(sid).unshift(conv);
    }
    if (body.resume_id) conv.resume_id = body.resume_id;
    const last = conv.messages.at(-1);
    conv.messages = [
      ...conv.messages,
      ...numbered([{ role: "user", content: body.message }, ...outcome.rows], last?.seq ?? 0, last?.turn ?? 0),
    ];
    const reply: AgentReply = {
      conversation_id: conv.id,
      message_id: conv.messages.length,
      assistant_message: "",
      tool_calls: [],
      referenced_jobs: [],
      tool_results: [],
      iterations: 1,
      stopped_reason: "final_answer",
      model: "m",
      usage: {},
      latency_ms: 1,
      ...outcome.reply,
    };
    return HttpResponse.json(reply);
  }

  const handlers = [
    http.get(base, ({ request }) =>
      HttpResponse.json(of(record(request)).map(({ messages, ...c }) => ({ ...c, message_count: messages.length }))),
    ),
    http.get(`${base}/:id`, ({ request, params }) => {
      const conv = of(record(request)).find((c) => c.id === params.id);
      return conv ? HttpResponse.json({ ...conv, message_count: 0, messages: conv.messages.slice(-200) }) : missing();
    }),
    http.get(`${base}/:id/messages`, ({ request, params }) => {
      const q = new URL(request.url).searchParams;
      const before = Number(q.get("before_seq"));
      const conv = of(record(request, { before_seq: before })).find((c) => c.id === params.id);
      return conv ? HttpResponse.json(conv.messages.filter((m) => m.seq < before).slice(-Number(q.get("limit")))) : missing();
    }),
    http.delete(`${base}/:id`, async ({ request, params }) => {
      const sid = record(request);
      await config.holdDelete;
      if (config.deleteError) return fail(config.deleteError);
      if (!sid || !of(sid).some((c) => c.id === params.id)) return missing();
      config.conversations[sid] = of(sid).filter((c) => c.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${TEST_API}/agent/chat`, async ({ request }) => {
      const body = (await request.json()) as SendBody;
      return handleTurn(record(request, body), body, null);
    }),
    http.post(`${base}/:id/messages`, async ({ request, params }) => {
      const body = (await request.json()) as SendBody;
      const sid = record(request, body);
      if (!of(sid).some((c) => c.id === params.id)) return missing();
      return handleTurn(sid, body, String(params.id));
    }),
  ];
  return { log, handlers };
}
