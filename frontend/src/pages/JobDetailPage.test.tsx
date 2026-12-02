/** Job detail, match, skill gap and outreach through the real app, with MSW as the backend. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { describe, expect, it, vi } from "vitest";

import { type FakeSession, renderDashboard, section } from "../test/fakeBackend";
import { draftFixture, fakeJobs, type FakeJobs, singleMatchFixture, skillGapFixture } from "../test/fakeJobs";
import { jobFixture, matchResponseFixture, resumeFixture } from "../test/fixtures";

const B = "SessionB_switched_target_01";
const RESUME = resumeFixture();
const OTHER = resumeFixture({ id: "22222222-2222-4222-8222-222222222222", filename: "other.pdf" });

function renderJob(
  config: FakeJobs = {},
  session: FakeSession = { resumes: [RESUME] },
  { path = "/jobs/1", more = {} }: { path?: string; more?: Record<string, FakeSession> } = {},
) {
  const jobs = fakeJobs({
    job: jobFixture(),
    match: (rid) => singleMatchFixture(rid),
    skillGap: skillGapFixture(),
    outreach: () => draftFixture(),
    ...config,
  });
  const app = renderDashboard((A) => ({ [A]: session, ...more }), jobs.handlers, path);
  const calls = (end: string) => jobs.log.filter((r) => r.path.endsWith(end));
  return { ...app, jobLog: jobs.log, calls };
}

/** A promise the test resolves by hand, so an answer is guaranteed to arrive AFTER the switch. */
function gate() {
  let open: () => void = () => {};
  const hold = new Promise<void>((resolve) => (open = resolve));
  return { hold, open };
}

async function switchTo(key: string) {
  await userEvent.click(screen.getByRole("button", { name: "Session" }));
  await userEvent.type(screen.getByLabelText("Continue an existing session"), key);
  await userEvent.click(screen.getByRole("button", { name: "Switch" }));
  await userEvent.keyboard("{Escape}");
}

describe("the job", () => {
  it("shows the listing, says what is missing, and is loaded without a session key", async () => {
    const { calls } = renderJob({ job: jobFixture({ salary_min: 90000, salary_max: 120000, preferred_skills: [] }) });
    expect(await screen.findByRole("heading", { level: 1, name: "Backend Engineer" })).toBeInTheDocument();
    const about = section("About the job");
    expect(about).toHaveTextContent("$90,000 – $120,000");
    expect(about).toHaveTextContent("2–5 years");
    expect(about).toHaveTextContent("IndustryNot stated");
    expect(about).toHaveTextContent("None listed.");
    expect(screen.getByText("Synthetic listing")).toBeInTheDocument();
    expect(calls("/jobs/1")[0]?.session).toBeNull();
  });

  it("shows 'Job not found' for an impossible id without asking the backend", async () => {
    const { jobLog } = renderJob({}, { resumes: [] }, { path: "/jobs/99999999999" });
    expect(await screen.findByRole("heading", { name: "Job not found" })).toBeInTheDocument();
    expect(jobLog).toEqual([]);
  });

  it("shows 'Job not found' for a 404", async () => {
    renderJob({ job: { status: 404, detail: "job not found" } });
    expect(await screen.findByRole("heading", { name: "Job not found" })).toBeInTheDocument();
  });

  it("without a resume, shows only the job and asks for nothing personal", async () => {
    const { jobLog } = renderJob({}, { resumes: [] });
    expect(await screen.findByText(/Upload a resume on the dashboard to see how well you match/)).toBeInTheDocument();
    expect(jobLog.filter((r) => r.path.startsWith("/resumes"))).toEqual([]);
  });
});

describe("match", () => {
  it("scores with explain: false and never shows a missing signal as zero", async () => {
    const { calls, sessionA } = renderJob();
    const breakdown = await screen.findByRole("list", { name: "Score breakdown" });
    expect(section("Your match")).toHaveTextContent("Match score 67/100");
    const item = (name: string) => within(breakdown).getByRole("heading", { name }).closest("li") as HTMLElement;
    expect(within(breakdown).getAllByRole("listitem")).toHaveLength(5);
    expect(item("Skill overlap")).toHaveTextContent("Scored");
    expect(item("Skill overlap")).toHaveTextContent("75/100");
    expect(item("Skill overlap")).toHaveTextContent("47.1%");

    expect(item("Experience")).toHaveTextContent("Not available");
    expect(item("Experience")).toHaveTextContent("Not counted");
    expect(item("Experience").textContent).not.toContain("0");
    expect(item("Salary")).toHaveTextContent("Unknown");
    expect(item("Salary")).toHaveTextContent("Points added2.9"); // the neutral points it really added
    expect(item("Salary")).toHaveTextContent("a neutral value was counted");
    expect(item("Salary")).not.toHaveTextContent("/100");

    expect(section("Your match")).toHaveTextContent("“Built Python APIs”");
    expect(calls("/match")).toEqual([
      { path: `/resumes/${RESUME.id}/jobs/1/match`, session: sessionA, body: { explain: false } },
    ]);
  });

  it("does not score by itself when that could create an embedding with AI", async () => {
    const { calls } = renderJob({}, { resumes: [resumeFixture({ embedding_status: "failed" })] });
    const button = await screen.findByRole("button", { name: "Calculate match" });
    expect(calls("/match")).toEqual([]);
    await userEvent.click(button);
    expect(await screen.findByRole("list", { name: "Score breakdown" })).toBeInTheDocument();
    expect(calls("/match")).toHaveLength(1);
  });

  it("asks AI only on click, keeps the rule-based score, and remembers the answer", async () => {
    const ai = singleMatchFixture(RESUME.id, { explanation_source: "llm" });
    ai.result = { ...ai.result, match_score: 1, why_relevant: ["AI reason."] };
    const { calls } = renderJob(
      { match: (rid, explain) => (explain ? ai : singleMatchFixture(rid)) },
      { resumes: [RESUME], matches: { [RESUME.id]: matchResponseFixture(RESUME.id) } },
    );
    const panel = await screen.findByRole("region", { name: "Your match" });
    expect(await within(panel).findByText("Rule-based reason.")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Generate AI match explanation" }));
    expect(await within(panel).findByText("AI reason.")).toBeInTheDocument();
    expect(within(panel).getByText("Explanation written by AI")).toBeInTheDocument();
    expect(panel).toHaveTextContent("Match score 67/100"); // not the 1 in the AI answer

    // Leave for the dashboard and come back through its match link: no second AI request.
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Dashboard" }));
    await userEvent.click(await screen.findByRole("link", { name: "Backend Engineer" }));
    expect(await screen.findByText("AI reason.")).toBeInTheDocument();
    expect(calls("/match").map((c) => c.body)).toEqual([{ explain: false }, { explain: true }]);
  });

  it("is honest when AI is not set up, and offers it again", async () => {
    renderJob({
      match: (rid, explain) =>
        singleMatchFixture(rid, {
          warnings: explain ? ["GEMINI_API_KEY not configured: explanations are rule-based."] : [],
        }),
    });
    const panel = await screen.findByRole("region", { name: "Your match" });
    await userEvent.click(await within(panel).findByRole("button", { name: "Generate AI match explanation" }));
    expect(await within(panel).findByRole("list", { name: "Match notes" })).toHaveTextContent("explanations are rule-based");
    expect(within(panel).getByText("Rule-based explanation")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Generate AI match explanation" })).toBeEnabled();
  });

  it("shows a failed AI request and keeps the score", async () => {
    renderJob({
      match: (rid, explain) =>
        explain ? { status: 409, detail: "resume profile not available" } : singleMatchFixture(rid),
    });
    const panel = await screen.findByRole("region", { name: "Your match" });
    await userEvent.click(await within(panel).findByRole("button", { name: "Generate AI match explanation" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("This resume has no extracted profile right now.");
    expect(panel).toHaveTextContent("Match score 67/100");
  });
});

describe("skill gap", () => {
  it("shows priorities and the learning order, each gap once", async () => {
    renderJob();
    const gap = await screen.findByRole("region", { name: "Skill gap" });
    const missing = await within(gap).findByRole("list", { name: "Missing required skills" });
    expect(missing).toHaveTextContent("kubernetesHigh priority");
    expect(missing).not.toHaveTextContent("sql"); // partly covered, so listed only there
    expect(within(gap).getByRole("list", { name: "Partly covered skills" })).toHaveTextContent("sqlMedium priority");
    expect(within(gap).getByRole("list", { name: "Missing optional skills" })).toHaveTextContent("terraformLow priority");
    expect(within(gap).getByRole("list", { name: "Required skills you have" })).toHaveTextContent(
      "python · used in paid work",
    );
    expect(gap).toHaveTextContent("33.3%");
    expect(gap).toHaveTextContent("The job lists none"); // null is not 0%
    const steps = within(within(gap).getByRole("list", { name: "Learning order" })).getAllByRole("listitem");
    expect(steps.map((s) => s.textContent?.slice(0, 6))).toEqual(["1. doc", "2. kub", "3. sql"]);
    expect(steps[0]).toHaveTextContent("Unlocks: kubernetes.");
  });
});

describe("outreach", () => {
  const panel = () => within(section("Outreach draft"));

  it("writes an email draft only on click; it can be edited and copied", async () => {
    const user = userEvent.setup(); // installs a working clipboard
    const { calls, sessionA } = renderJob({
      outreach: () => draftFixture({ message_type: "email", subject: "Role", removed_claims: ["I led 50 people."] }),
    });
    await screen.findByRole("region", { name: "Outreach draft" });
    await user.selectOptions(await panel().findByLabelText("Message type"), "email");
    await user.selectOptions(panel().getByLabelText("Tone"), "concise");
    await user.type(panel().getByLabelText(/Recipient name/), "Sam");
    expect(calls("/outreach")).toEqual([]);
    await user.click(panel().getByRole("button", { name: "Generate draft" }));

    expect(await panel().findByText("Draft — not sent")).toBeInTheDocument();
    expect(panel().getByText("Written by AI")).toBeInTheDocument();
    expect(panel().getByRole("list", { name: "Fill in before sending" })).toHaveTextContent("your name");
    expect(panel().getByRole("list", { name: /^Removed because/ })).toHaveTextContent("I led 50 people.");
    expect(calls("/outreach")).toEqual([
      {
        path: `/resumes/${RESUME.id}/jobs/1/outreach`,
        session: sessionA,
        body: { message_type: "email", tone: "concise", recipient_name: "Sam", recipient_role: null },
      },
    ]);

    await user.clear(panel().getByLabelText("Message"));
    await user.type(panel().getByLabelText("Message"), "My words");
    expect(panel().getByText("Edited by you")).toBeInTheDocument();
    await user.click(panel().getByRole("button", { name: "Copy to clipboard" }));
    expect(await panel().findByText("Copied to the clipboard.")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe("Subject: Role\n\nMy words");
  });

  it("says when copying is blocked, and marks a template draft", async () => {
    const user = userEvent.setup();
    renderJob({ outreach: () => draftFixture({ source: "template" }) });
    await user.click(await screen.findByRole("button", { name: "Generate draft" }));
    expect(await panel().findByText("Built from a template (no AI)")).toBeInTheDocument();
    expect(panel().queryByLabelText("Subject")).not.toBeInTheDocument();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("blocked"));
    await user.click(panel().getByRole("button", { name: "Copy to clipboard" }));
    expect(await panel().findByText(/Copy failed/)).toBeInTheDocument();
  });

  it("a failed second try keeps the edited draft", async () => {
    let fail = false;
    renderJob({
      outreach: () =>
        fail
          ? { status: 503, detail: { code: "llm_unavailable", message: "The AI service is temporarily unavailable." } }
          : draftFixture(),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Generate draft" }));
    await userEvent.type(await panel().findByLabelText("Message"), " EDIT");
    fail = true;
    await userEvent.click(panel().getByRole("button", { name: "Generate a new draft" }));
    expect(await panel().findByRole("alert")).toHaveTextContent("The AI service is temporarily unavailable.");
    expect(panel().getByLabelText("Message")).toHaveValue(`${draftFixture().body} EDIT`);
  });
});

describe("switching", () => {
  it("another resume starts fresh: new score, no old draft", async () => {
    const { calls } = renderJob({}, { resumes: [RESUME, OTHER] });
    await userEvent.click(await screen.findByRole("button", { name: "Generate draft" }));
    await screen.findByText("Draft — not sent");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Resume" }), OTHER.id);
    await waitFor(() => expect(calls("/match").at(-1)?.path).toBe(`/resumes/${OTHER.id}/jobs/1/match`));
    expect(screen.queryByText("Draft — not sent")).not.toBeInTheDocument();
    await waitFor(() => expect(section("Your match")).toHaveTextContent("For other.pdf"));
  });

  it("a draft still being written when the session changes never appears in the new session", async () => {
    const { hold, open } = gate();
    const { calls, sessionA, sessionStore, queryClient } = renderJob(
      { hold, outreach: () => draftFixture({ body: "Text about session A's resume, secret." }) },
      { resumes: [RESUME] },
      { more: { [B]: { resumes: [OTHER] } } },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Generate draft" }));
    await switchTo(B);
    expect(sessionStore.get()).toBe(B);
    await waitFor(() => expect(section("Your match")).toHaveTextContent("For other.pdf"));
    open();
    await act(() => delay(100));
    expect(calls("/outreach")).toHaveLength(1);
    expect(screen.queryByText("Draft — not sent")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(/secret/)).not.toBeInTheDocument();
    const ofB = calls("/match").filter((c) => c.session === B);
    expect(ofB.length).toBeGreaterThan(0);
    expect(ofB.every((c) => c.path.includes(OTHER.id))).toBe(true);
    expect(queryClient.getQueryCache().getAll().some((q) => q.queryKey.includes(sessionA))).toBe(false);
  });

  it("a late AI explanation is neither saved nor shown after a session change", async () => {
    const { hold, open } = gate();
    const { sessionA, queryClient, calls } = renderJob(
      { hold, match: (rid, explain) => singleMatchFixture(rid, explain ? { explanation_source: "llm" } : {}) },
      { resumes: [RESUME] },
      { more: { [B]: { resumes: [OTHER] } } },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Generate AI match explanation" }));
    await waitFor(() => expect(calls("/match").some((c) => (c.body as { explain: boolean }).explain)).toBe(true));
    await switchTo(B);
    open();
    await act(() => delay(100));
    expect(screen.queryByText("Explanation written by AI")).not.toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll().some((q) => q.queryKey.includes(sessionA))).toBe(false);
  });
});
