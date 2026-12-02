/** Job search through the real app, with MSW as the backend. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { SearchRequest } from "../api/types";
import { type FakeSession, renderDashboard, section } from "../test/fakeBackend";
import { fakeJobs, type FakeJobs, rankedJobFixture, searchFixture } from "../test/fakeJobs";
import { jobFixture, resumeFixture } from "../test/fixtures";

const B = "SessionB_switched_target_01";
const RESUME = resumeFixture();
const OTHER = resumeFixture({ id: "22222222-2222-4222-8222-222222222222", filename: "other.pdf" });

function renderJobs(
  config: FakeJobs,
  session: FakeSession = { resumes: [RESUME] },
  more: Record<string, FakeSession> = {},
) {
  const jobs = fakeJobs(config);
  const app = renderDashboard((A) => ({ [A]: session, ...more }), jobs.handlers, "/jobs");
  const searches = () => jobs.log.filter((r) => r.path === "/jobs/search");
  const lastBody = () => searches().at(-1)?.body as SearchRequest;
  return { ...app, searches, lastBody };
}

const results = () => within(section("Results"));
const form = () => within(screen.getByRole("search", { name: "Search jobs" }));

describe("with and without a resume", () => {
  it("ranks for the active resume, once, under this session", async () => {
    const { searches, sessionA } = renderJobs({ search: () => searchFixture() });
    const card = await screen.findByRole("article", { name: "Backend Engineer" });
    expect(card).toHaveTextContent("Match score 72/100");
    expect(card).toHaveTextContent("Salary not listed");
    expect(card).toHaveTextContent("Synthetic listing");
    expect(within(card).getByRole("list", { name: /^Matching skills/ })).toHaveTextContent("python");
    expect(within(card).getByRole("list", { name: /^Missing required/ })).toHaveTextContent("postgresql");
    expect(within(card).getByRole("link")).toHaveAttribute("href", "/jobs/1");
    expect(searches()).toHaveLength(1);
    expect(searches()[0]).toMatchObject({ session: sessionA, body: { resume_id: RESUME.id, query: null, page: 1 } });
  });

  it("without a resume: no session key is sent and no match score is shown", async () => {
    const { searches } = renderJobs(
      {
        search: () =>
          searchFixture({
            mode: "filter_only",
            skill_basis: "none",
            results: [rankedJobFixture({ matched_skills: [], missing_required_skills: null })],
          }),
      },
      { resumes: [] },
    );
    const card = await screen.findByRole("article");
    expect(card).not.toHaveTextContent("Match score");
    expect(results().getByText("Filters only")).toBeInTheDocument();
    expect(screen.getByText(/You have no resume yet/)).toBeInTheDocument();
    expect(searches()).toHaveLength(1);
    expect(searches()[0]).toMatchObject({ session: null, body: { resume_id: null } });
  });

  it("does not send a resume whose profile was not extracted", async () => {
    const failed = resumeFixture({ extraction_status: "failed", has_profile: false });
    const { lastBody } = renderJobs({ search: () => searchFixture() }, { resumes: [failed] });
    await screen.findByRole("article");
    expect(lastBody().resume_id).toBeNull();
    expect(screen.getByText(/has no extracted profile/)).toBeInTheDocument();
  });

  it("switches resume, and can search without one", async () => {
    const { lastBody } = renderJobs({ search: () => searchFixture() }, { resumes: [RESUME, OTHER] });
    const picker = await screen.findByRole("combobox", { name: "Resume" });
    await userEvent.selectOptions(picker, OTHER.id);
    await waitFor(() => expect(lastBody().resume_id).toBe(OTHER.id));
    await userEvent.selectOptions(picker, "Search without a resume");
    await waitFor(() => expect(lastBody().resume_id).toBeNull());
    expect(await screen.findByRole("article")).not.toHaveTextContent("Match score");
  });
});

describe("searching", () => {
  it("sends the query and every filter on submit, not while typing", async () => {
    const { searches, lastBody } = renderJobs({ search: () => searchFixture() });
    await screen.findByRole("article");
    await userEvent.type(form().getByLabelText("Keywords"), " python api ");
    await userEvent.type(form().getByLabelText("Location"), "Berlin");
    await userEvent.click(form().getByLabelText("Also show remote jobs"));
    await userEvent.type(form().getByLabelText(/Minimum salary/), "90000");
    await userEvent.click(form().getByLabelText("Also show jobs with no listed salary"));
    await userEvent.type(form().getByLabelText("Technologies"), "python, docker,python,");
    await userEvent.selectOptions(form().getByLabelText("Technology match"), "all");
    await userEvent.click(form().getByLabelText("Hybrid"));
    await userEvent.click(form().getByLabelText("Senior"));
    await userEvent.click(form().getByLabelText("Full-time"));
    expect(searches()).toHaveLength(1);

    await userEvent.click(form().getByRole("button", { name: "Search jobs" }));
    await waitFor(() => expect(searches()).toHaveLength(2));
    expect(lastBody()).toMatchObject({
      query: "python api",
      sort: "relevance",
      filters: {
        location: "Berlin",
        location_includes_remote: false,
        remote_only: false,
        remote_types: ["hybrid"],
        min_salary: 90000,
        include_unknown_salary: true,
        technologies: ["python", "docker"],
        technology_match: "all",
        seniority: ["senior"],
        employment_types: ["full_time"],
      },
    });
  });

  it("never sends remote-only together with other work arrangements", async () => {
    const { lastBody, searches } = renderJobs({ search: () => searchFixture() });
    await screen.findByRole("article");
    await userEvent.click(form().getByLabelText("Hybrid"));
    await userEvent.click(form().getByLabelText("Remote only"));
    await userEvent.click(form().getByRole("button", { name: "Search jobs" }));
    await waitFor(() => expect(searches()).toHaveLength(2));
    expect(lastBody().filters).toMatchObject({ remote_only: true, remote_types: null });
  });

  it("explains invalid input and does not search", async () => {
    const { searches } = renderJobs({ search: () => searchFixture() });
    await screen.findByRole("article");
    await userEvent.type(form().getByLabelText("Location"), "B");
    await userEvent.type(form().getByLabelText(/Minimum salary/), "lots");
    await userEvent.click(form().getByRole("button", { name: "Search jobs" }));
    expect(form().getByText("Type at least 2 characters.")).toBeInTheDocument();
    expect(form().getByText(/Enter a whole number/)).toBeInTheDocument();
    expect(searches()).toHaveLength(1);
  });

  it("shows the search mode, backend warnings and the pool limit", async () => {
    renderJobs({
      search: () =>
        searchFixture({
          mode: "lexical",
          total: 100,
          candidate_pool_capped: true,
          warnings: ["Semantic search unavailable; using keyword relevance."],
        }),
    });
    expect(await results().findByText("Keyword search")).toBeInTheDocument();
    const notes = results().getByRole("list", { name: "Search notes" });
    expect(notes).toHaveTextContent("Semantic search unavailable; using keyword relevance.");
    expect(notes).toHaveTextContent("Only the first 100 candidate jobs were ranked");
  });

  it("pages through results, reuses cached pages, and sorting goes back to page 1", async () => {
    const { searches, lastBody } = renderJobs({
      search: (b) =>
        searchFixture({
          total: 12,
          page: b.page,
          results: [rankedJobFixture({ job: jobFixture({ id: b.page, title: `Job page ${b.page}` }) })],
        }),
    });
    await screen.findByRole("article", { name: "Job page 1" });
    expect(results().getByRole("button", { name: "Previous" })).toBeDisabled();
    await userEvent.click(results().getByRole("button", { name: "Next" }));
    await screen.findByRole("article", { name: "Job page 2" });
    expect(results().getByText("12 jobs · page 2 of 2")).toBeInTheDocument();
    expect(results().getByRole("button", { name: "Next" })).toBeDisabled();
    await userEvent.click(results().getByRole("button", { name: "Previous" }));
    await screen.findByRole("article", { name: "Job page 1" });
    expect(searches()).toHaveLength(2); // page 1 came from the cache

    await userEvent.click(results().getByRole("button", { name: "Next" }));
    await userEvent.selectOptions(results().getByLabelText("Sort by"), "salary");
    await waitFor(() => expect(lastBody()).toMatchObject({ sort: "salary", page: 1 }));
  });

  it("recovers from a failure, and shows an empty result", async () => {
    let fail = true;
    renderJobs({
      search: () => (fail ? { status: 500, detail: "internal server error" } : searchFixture({ total: 0, results: [] })),
    });
    expect(await results().findByRole("alert")).toHaveTextContent("The search failed");
    fail = false;
    await userEvent.click(results().getByRole("button", { name: "Retry" }));
    expect(await results().findByRole("heading", { name: "No jobs found" })).toBeInTheDocument();
  });
});

describe("navigation and sessions", () => {
  it("keeps the search when a job is opened and left", async () => {
    renderJobs({ search: () => searchFixture(), job: jobFixture() }, { resumes: [] });
    await screen.findByRole("article");
    await userEvent.type(form().getByLabelText("Keywords"), "python");
    await userEvent.click(form().getByRole("button", { name: "Search jobs" }));
    await userEvent.click(await screen.findByRole("link", { name: "Backend Engineer" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Backend Engineer" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Back to jobs" }));
    expect(await screen.findByLabelText("Keywords")).toHaveValue("python");
  });

  it("a session switch clears the search and the old ranking", async () => {
    const { lastBody, searches } = renderJobs(
      {
        search: (b) =>
          searchFixture({
            results: [rankedJobFixture({ job: jobFixture({ title: b.resume_id ? "Personal result" : "Public result" }) })],
          }),
      },
      { resumes: [RESUME] },
      { [B]: { resumes: [] } },
    );
    await screen.findByRole("article", { name: "Personal result" });
    await userEvent.type(form().getByLabelText("Keywords"), "secret plan");
    await userEvent.click(form().getByRole("button", { name: "Search jobs" }));
    await waitFor(() => expect(lastBody().query).toBe("secret plan"));
    const before = searches().length;

    await userEvent.click(screen.getByRole("button", { name: "Session" }));
    await userEvent.type(screen.getByLabelText("Continue an existing session"), B);
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await userEvent.keyboard("{Escape}");

    expect(await screen.findByRole("article", { name: "Public result" })).toBeInTheDocument();
    expect(screen.getByLabelText("Keywords")).toHaveValue("");
    expect(screen.queryByRole("article", { name: "Personal result" })).not.toBeInTheDocument();
    const after = searches().slice(before);
    expect(after.length).toBeGreaterThan(0);
    for (const r of after) expect(r.body).toMatchObject({ query: null, resume_id: null });
  });
});
