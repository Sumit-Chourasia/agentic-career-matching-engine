/** The career assistant through the real app, with MSW as the backend (no real AI). */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { conversation, fakeAgent, type FakeAgent, type FakeTurn, tool } from "../test/fakeAgent";
import { type FakeSession, renderDashboard } from "../test/fakeBackend";
import { draftFixture, fakeJobs, singleMatchFixture, skillGapFixture } from "../test/fakeJobs";
import { healthFixture, jobFixture, resumeFixture } from "../test/fixtures";
import { server, TEST_API } from "../test/server";

const B = "SessionB_switched_target_01";
const RESUME = resumeFixture();
const OTHER = resumeFixture({ id: "22222222-2222-4222-8222-222222222222", filename: "other.pdf" });

interface Options {
  mine?: ReturnType<typeof conversation>[];
  agent?: Omit<FakeAgent, "conversations">;
  session?: FakeSession;
  other?: ReturnType<typeof conversation>[];
  llm?: boolean;
}

function renderAssistant({ mine = [], agent = {}, session = { resumes: [RESUME] }, other = [], llm = true }: Options = {}) {
  const conversations: FakeAgent["conversations"] = { [B]: other };
  const fake = fakeAgent({ conversations, ...agent });
  const jobs = fakeJobs({ job: jobFixture(), match: (r) => singleMatchFixture(r), skillGap: skillGapFixture() });
  const app = renderDashboard(
    (A) => {
      conversations[A] = mine;
      return { [A]: session, [B]: { resumes: [] } };
    },
    [...fake.handlers, ...jobs.handlers, http.get(`${TEST_API}/health`, () => HttpResponse.json(healthFixture({ llm_configured: llm })))],
    "/assistant",
  );
  const posts = () => fake.log.filter((r) => r.method === "POST");
  const deletes = () => fake.log.filter((r) => r.method === "DELETE");
  return { ...app, log: fake.log, posts, deletes };
}

const answer = (text: string): FakeTurn => ({ rows: [{ role: "assistant", content: text }] });
const box = () => screen.findByLabelText("Your message");
const side = () => within(screen.getByRole("complementary", { name: "Conversation list" }));
const sendButton = () => screen.getByRole("button", { name: "Send" });

async function say(text: string) {
  await userEvent.type(await box(), text);
  await userEvent.click(sendButton());
}
async function openChat(title: string) {
  await userEvent.click(await side().findByRole("button", { name: new RegExp(`^${title}`) }));
}
async function switchTo(key: string) {
  await userEvent.click(screen.getByRole("button", { name: "Session" }));
  await userEvent.type(screen.getByLabelText("Continue an existing session"), key);
  await userEvent.click(screen.getByRole("button", { name: "Switch" }));
  await userEvent.keyboard("{Escape}");
}
/** Resolved by hand, so an answer is guaranteed to arrive when the test wants it. */
function gate() {
  let open: () => void = () => {};
  const hold = new Promise<void>((resolve) => (open = resolve));
  return { hold, open };
}

describe("sending", () => {
  it("starts a conversation with the first message, using the active resume", async () => {
    const { posts, sessionA } = renderAssistant({ agent: { answer: () => answer("Hello, here to help.") } });
    await screen.findByText(/The assistant uses this resume/);
    await say("Hi there");
    expect(await screen.findByText("Hello, here to help.")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Conversation" })).getByText("Hi there")).toBeInTheDocument();
    expect(await side().findByRole("button", { name: /^Hi there/ })).toHaveAttribute("aria-current", "true");
    expect(await box()).toHaveValue("");
    expect(posts()).toEqual([
      { method: "POST", path: "/agent/chat", session: sessionA, body: { message: "Hi there", resume_id: RESUME.id } },
    ]);

    await say("Second");
    await waitFor(() => expect(posts()[1]?.path).toBe("/agent/conversations/new-1/messages"));
  });

  it("a starter prompt only fills the box", async () => {
    const { posts } = renderAssistant();
    await userEvent.click(await screen.findByRole("button", { name: /What skills am I missing/ }));
    expect(await box()).toHaveValue("What skills am I missing for my top match?");
    expect(posts()).toEqual([]);
  });

  it("shows the message at once, and blocks a second send while waiting", async () => {
    const { hold, open } = gate();
    const { posts } = renderAssistant({ agent: { holdSend: hold, answer: () => answer("Done") } });
    await say("Only once");
    expect(await screen.findByText("The assistant is working…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Waiting for the reply…" })).toBeDisabled();
    await userEvent.type(await box(), "{Enter}");
    open();
    expect(await screen.findByText("Done")).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
  });

  it("Enter sends, Shift+Enter makes a new line", async () => {
    const { posts } = renderAssistant({ agent: { answer: () => answer("ok") } });
    await userEvent.type(await box(), "a{Shift>}{Enter}{/Shift}b{Enter}");
    await screen.findByText("ok");
    expect(posts()[0]?.body).toMatchObject({ message: "a\nb" });
  });

  it("allows 4,000 characters and not one more", async () => {
    renderAssistant();
    fireEvent.change(await box(), { target: { value: "x".repeat(4001) } });
    expect(screen.getByText("Your message is 1 characters too long.")).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    fireEvent.change(await box(), { target: { value: "x".repeat(4000) } });
    expect(sendButton()).toBeEnabled();
    expect(screen.getByText(/^4000 \/ 4000/)).toBeInTheDocument();
    fireEvent.change(await box(), { target: { value: "   " } });
    expect(sendButton()).toBeDisabled();
  });

  it("can use another resume, or none; a linked resume cannot be removed", async () => {
    const { posts } = renderAssistant({
      session: { resumes: [RESUME, OTHER] },
      mine: [conversation("c1", "Linked chat", [], { resume_id: OTHER.id })],
      agent: { answer: () => answer("ok") },
    });
    const picker = () => screen.findByRole("combobox", { name: "Resume" });
    await userEvent.selectOptions(await picker(), "No resume");
    await say("one");
    await screen.findByText("ok");
    expect(posts()[0]?.body).toMatchObject({ resume_id: null });

    await openChat("Linked chat");
    await waitFor(async () => expect(await picker()).toHaveValue(OTHER.id));
    expect(within(await picker()).queryByRole("option", { name: "No resume" })).not.toBeInTheDocument();
    await userEvent.selectOptions(await picker(), RESUME.id);
    await say("two");
    await waitFor(() => expect(posts()[1]?.body).toMatchObject({ resume_id: RESUME.id }));
  });

  it("keeps the chat while the user looks at a job", async () => {
    const { hold, open } = gate();
    renderAssistant({ agent: { holdSend: hold, answer: () => answer("Finished later") } });
    await say("Slow question");
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    await userEvent.click(nav.getByRole("link", { name: "Dashboard" }));
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    await userEvent.click(nav.getByRole("link", { name: "Assistant" }));
    expect(await screen.findByText("The assistant is working…")).toBeInTheDocument();
    open();
    expect(await screen.findByText("Finished later")).toBeInTheDocument();
  });
});

describe("a reload while waiting", () => {
  it("does not show the same message twice", async () => {
    const { hold, open } = gate();
    const chat = conversation("c1", "Chat", [{ role: "user", content: "Earlier" }]);
    const { queryClient } = renderAssistant({ mine: [chat], agent: { holdSend: hold, answer: () => answer("Reply") } });
    await openChat("Chat");
    await screen.findByText("Earlier");
    await say("Only one of me");
    await screen.findByText("The assistant is working…");
    // The real backend saves the question before it answers.
    const before = chat.messages;
    chat.messages = [...before, { ...before[0]!, id: 2, seq: 2, turn: 2, content: "Only one of me" }];
    await act(() => queryClient.invalidateQueries());
    const panel = within(screen.getByRole("region", { name: "Messages" }));
    expect(panel.getAllByText("Only one of me")).toHaveLength(1);
    expect(panel.getByText("The assistant is working…")).toBeInTheDocument();
    chat.messages = before;
    open();
    expect(await screen.findByText("Reply")).toBeInTheDocument();
  });
});

describe("tools, jobs and drafts", () => {
  const search = {
    ranked_against_resume: true,
    results: [{ job_id: 1, title: "Backend Engineer", company: "Northwind Labs", match_score: 81.6 }],
  };

  it("shows each tool, its result, job links and an editable draft", async () => {
    const user = userEvent.setup();
    renderAssistant({
      agent: {
        answer: () => ({
          rows: [
            { role: "assistant", content: null, tool_calls: [{ id: "c1", name: "search_jobs", args: {} }] },
            tool("search_jobs", search),
            tool("get_skill_gap", null, { error: "job 9 not found" }),
            tool("draft_outreach", draftFixture({ removed_claims: ["I led 50 people."] })),
            { role: "assistant", content: "<b>All done</b>" },
          ],
        }),
      },
    });
    await user.type(await box(), "Go");
    await user.click(sendButton());

    expect(await screen.findByText("<b>All done</b>")).toBeInTheDocument(); // shown as text, never as HTML
    const tools = screen.getAllByRole("list", { name: "Tools used" });
    expect(tools.map((t) => t.textContent)).toEqual([
      "Searched jobs: oksearch_jobssearch_jobs summary",
      "Checked skill gap: errorget_skill_gapjob 9 not found",
      "Drafted a message: okdraft_outreachdraft_outreach summary",
    ]);
    const jobs = screen.getByRole("list", { name: "Jobs in this answer" });
    expect(jobs).toHaveTextContent("Backend Engineer · Northwind Labs · match 82/100");
    expect(within(jobs).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/jobs/1"]);

    const draft = within(screen.getByRole("region", { name: "Draft" }));
    expect(draft.getByText("Draft — not sent")).toBeInTheDocument();
    expect(draft.getByRole("list", { name: "Fill in before sending" })).toHaveTextContent("your name");
    expect(draft.getByRole("list", { name: /^Removed because/ })).toHaveTextContent("I led 50 people.");
    await user.clear(draft.getByLabelText("Message"));
    await user.type(draft.getByLabelText("Message"), "My own words");
    await user.click(draft.getByRole("button", { name: "Copy to clipboard" }));
    expect(await draft.findByText("Copied to the clipboard.")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe("My own words");
  });

  it("shows saved tools and drafts again when a conversation is opened, and links to the job", async () => {
    renderAssistant({
      mine: [conversation("c1", "Saved", [{ role: "user", content: "q" }, tool("search_jobs", search), tool("draft_outreach", draftFixture())])],
    });
    await openChat("Saved");
    expect(await screen.findByText("Draft — not sent")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("list", { name: "Jobs in this answer" })).getByRole("link"));
    expect(await screen.findByRole("heading", { level: 1, name: "Backend Engineer" })).toBeInTheDocument();
  });
});

describe("failures", () => {
  it.each([
    [503, "llm_unavailable", "The career agent needs GEMINI_API_KEY to be configured.", "The assistant is not available"],
    [409, "turn_in_progress", "A reply is already being generated.", "A reply is already being written"],
  ])("a %i keeps the typed text and explains itself", async (status, code, message, title) => {
    let fail = true;
    const { posts } = renderAssistant({
      mine: [conversation("c1", "Chat")],
      agent: { answer: () => (fail ? { status, detail: { code, message } } : answer("Now it works")) },
    });
    await openChat("Chat");
    await say("Important question");
    expect(await screen.findByRole("alert")).toHaveTextContent(title);
    expect(await box()).toHaveValue("Important question");
    await userEvent.click(screen.getByRole("button", { name: "Refresh conversation" }));
    fail = false;
    await userEvent.click(sendButton());
    expect(await screen.findByText("Now it works")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(posts()).toHaveLength(2); // never sent again by itself
  });

  it("a lost connection warns that the message may have arrived", async () => {
    renderAssistant();
    await box();
    server.use(http.post(`${TEST_API}/agent/chat`, () => HttpResponse.error()));
    await say("Hello");
    expect(await screen.findByRole("alert")).toHaveTextContent("Your message may still have arrived");
    expect(await box()).toHaveValue("Hello");
  });

  it("a failed AI turn gives the text back, in the conversation that was created", async () => {
    renderAssistant({
      agent: {
        answer: () => ({
          rows: [{ role: "assistant", content: "The AI service is temporarily unavailable." }],
          reply: { stopped_reason: "model_error", model_error: { code: 503, transient: true } },
        }),
      },
    });
    await say("Try this");
    expect(await screen.findByText(/The AI service failed before it finished/)).toBeInTheDocument();
    expect(screen.getByText("The AI service is temporarily unavailable.")).toBeInTheDocument();
    expect(await box()).toHaveValue("Try this");
    expect(sendButton()).toBeEnabled();
  });

  it("says when the assistant hit its step limit", async () => {
    renderAssistant({ agent: { answer: () => ({ ...answer("Partial"), reply: { stopped_reason: "iteration_limit" } }) } });
    await say("Big task");
    expect(await screen.findByText(/reached its step limit/)).toBeInTheDocument();
    expect(await box()).toHaveValue("");
  });

  it("without an AI key: explains it, blocks sending, still reads and deletes", async () => {
    const { posts, deletes } = renderAssistant({ llm: false, mine: [conversation("c1", "Old chat", [{ role: "user", content: "Old question" }])] });
    expect(await screen.findByRole("note")).toHaveTextContent("needs an AI key");
    await openChat("Old chat");
    expect(await screen.findByText("Old question")).toBeInTheDocument();
    await userEvent.type(await box(), "x{Enter}");
    expect(sendButton()).toBeDisabled();
    expect(posts()).toEqual([]);
    await userEvent.click(side().getByRole("button", { name: "Delete Old chat" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(deletes()).toHaveLength(1));
  });
});

describe("conversations", () => {
  const two = () => [
    conversation("c1", "First chat", [{ role: "user", content: "Message one" }]),
    conversation("c2", null, [{ role: "user", content: "Message two" }]),
  ];

  it("lists them in order, switches between them, and keeps unsent text apart", async () => {
    renderAssistant({ mine: two() });
    const items = within(await side().findByRole("list", { name: "Conversations" })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent?.slice(0, 10))).toEqual(["First chat", "Untitled c"]);
    await openChat("First chat");
    expect(await screen.findByText("Message one")).toBeInTheDocument();
    await userEvent.type(await box(), "unsent");
    await openChat("Untitled conversation");
    expect(await screen.findByText("Message two")).toBeInTheDocument();
    expect(screen.queryByText("Message one")).not.toBeInTheDocument();
    expect(await box()).toHaveValue("");
    await openChat("First chat");
    expect(await box()).toHaveValue("unsent");
    await userEvent.click(side().getByRole("button", { name: "New conversation" }));
    expect(await screen.findByRole("list", { name: "Example questions" })).toBeInTheDocument();
  });

  it("opens from the drawer on small screens", async () => {
    renderAssistant({ mine: two() });
    await userEvent.click(await screen.findByRole("button", { name: "Conversations" }));
    const drawer = screen.getByRole("dialog", { name: "Conversations" });
    await userEvent.click(await within(drawer).findByRole("button", { name: /^First chat/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Message one")).toBeInTheDocument();
  });

  it("loads older messages with before_seq until the start is reached", async () => {
    const rows = Array.from({ length: 350 }, (_, i) => ({ role: "user" as const, content: `Number ${i + 1}.` }));
    const { log } = renderAssistant({ mine: [conversation("c1", "Long chat", rows)] });
    await openChat("Long chat");
    expect(await screen.findByText("Number 350.")).toBeInTheDocument();
    expect(screen.queryByText("Number 150.")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(await screen.findByText("Number 51.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(await screen.findByText("Number 1.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load older messages" })).not.toBeInTheDocument();
    expect(screen.getByText("Number 350.")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Conversation" })).getAllByRole("listitem")).toHaveLength(350);
    expect(log.filter((r) => r.path.endsWith("/messages")).map((r) => r.body)).toEqual([{ before_seq: 151 }, { before_seq: 51 }]);
  });

  it("keeps loaded older messages after a new reply", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ role: "user" as const, content: `Number ${i + 1}.` }));
    renderAssistant({ mine: [conversation("c1", "Long chat", rows)], agent: { answer: () => answer("Fresh reply") } });
    await openChat("Long chat");
    await userEvent.click(await screen.findByRole("button", { name: "Load older messages" }));
    await screen.findByText("Number 1.");
    await say("Next");
    expect(await screen.findByText("Fresh reply")).toBeInTheDocument();
    expect(screen.getByText("Number 1.")).toBeInTheDocument();
    expect(screen.getByText("Number 51.")).toBeInTheDocument();
  });

  it("cancelling a delete changes nothing", async () => {
    const { deletes } = renderAssistant({ mine: two() });
    await userEvent.click(await side().findByRole("button", { name: "Delete First chat" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/“First chat” and all its messages/);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(deletes()).toEqual([]);
    expect(await side().findByRole("button", { name: /^First chat/ })).toBeInTheDocument();
  });

  it("deletes the open conversation once, then shows a new one", async () => {
    const { hold, open } = gate();
    const { deletes } = renderAssistant({ mine: two(), agent: { holdDelete: hold } });
    await openChat("First chat");
    await screen.findByText("Message one");
    await userEvent.click(side().getByRole("button", { name: "Delete First chat" }));
    await userEvent.dblClick(screen.getByRole("button", { name: "Delete permanently" }));
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    open();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByRole("list", { name: "Example questions" })).toBeInTheDocument();
    expect(side().queryByRole("button", { name: /^First chat/ })).not.toBeInTheDocument();
    expect(deletes()).toHaveLength(1);
  });

  it("a failed delete keeps the conversation", async () => {
    renderAssistant({ mine: two(), agent: { deleteError: { status: 500, detail: "internal server error" } } });
    await userEvent.click(await side().findByRole("button", { name: "Delete First chat" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not delete the conversation");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await side().findByRole("button", { name: /^First chat/ })).toBeInTheDocument();
  });
});

describe("session safety", () => {
  it("a switch clears the open chat, the list and the unsent text", async () => {
    const { log, sessionA, sessionStore, queryClient } = renderAssistant({
      mine: [conversation("c1", "Private chat", [{ role: "user", content: "Secret of A" }])],
      other: [conversation("c9", "Chat of B")],
    });
    await openChat("Private chat");
    await screen.findByText("Secret of A");
    await userEvent.type(await box(), "unsent secret");
    await switchTo(B);
    expect(sessionStore.get()).toBe(B);
    expect(await side().findByRole("button", { name: /^Chat of B/ })).toBeInTheDocument();
    expect(screen.queryByText("Secret of A")).not.toBeInTheDocument();
    expect(side().queryByRole("button", { name: /^Private chat/ })).not.toBeInTheDocument();
    expect(await box()).toHaveValue("");
    expect(log.some((r) => r.session === B && r.path.includes("c1"))).toBe(false);
    expect(queryClient.getQueryCache().getAll().some((q) => q.queryKey.includes(sessionA))).toBe(false);

    await switchTo(sessionA); // coming back starts blank too
    expect(await side().findByRole("button", { name: /^Private chat/ })).toBeInTheDocument();
    expect(await box()).toHaveValue("");
    expect(screen.queryByText("Secret of A")).not.toBeInTheDocument();
  });

  it("a reply that arrives after a switch is not shown, opened or saved", async () => {
    const { hold, open } = gate();
    const { posts, sessionA, queryClient } = renderAssistant({ agent: { holdSend: hold, answer: () => answer("Late secret reply") } });
    await say("Question of A");
    await screen.findByText("The assistant is working…");
    await switchTo(B);
    await userEvent.type(await box(), "text of B");
    expect(screen.queryByText("The assistant is working…")).not.toBeInTheDocument();
    expect(sendButton()).toBeEnabled(); // B is not blocked by A's message
    open();
    await act(() => delay(150));
    expect(screen.queryByText(/Late secret reply|Question of A/)).not.toBeInTheDocument();
    expect(await box()).toHaveValue("text of B");
    expect(posts().map((p) => p.session)).toEqual([sessionA]);
    expect(queryClient.getQueryCache().getAll().some((q) => q.queryKey.includes(sessionA))).toBe(false);
  });

  it("a late reply cannot change a session that was left and opened again", async () => {
    const { hold, open } = gate();
    const { sessionA } = renderAssistant({ agent: { holdSend: hold, answer: () => answer("Late reply") } });
    await say("First try");
    await switchTo(B);
    await switchTo(sessionA);
    await userEvent.type(await box(), "new text");
    open();
    await act(() => delay(150));
    expect(await box()).toHaveValue("new text");
    expect(screen.queryByText("Late reply")).not.toBeInTheDocument();
  });
});
