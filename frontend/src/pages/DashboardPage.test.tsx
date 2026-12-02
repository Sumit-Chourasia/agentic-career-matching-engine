/**
 * Dashboard integration tests: the real router, AppShell, providers, query client and API client,
 * with MSW standing in for the backend (see test/fakeBackend.tsx for the rules it mirrors).
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { byFullText, findActiveResume, renderDashboard, requested, section } from "../test/fakeBackend";
import {
  matchResponseFixture,
  matchResultFixture,
  profileFixture,
  resumeFixture,
  skill,
} from "../test/fixtures";
import { TEST_API } from "../test/server";

const B = "SessionB_switched_target_01";

const RESUME = resumeFixture();
const OLDER = resumeFixture({ id: "22222222-2222-4222-8222-222222222222", filename: "old-cv.txt", created_at: "2026-10-01T08:00:00Z" });

function fullProfile() {
  return profileFixture(RESUME.id, {
    seniority_level: "mid",
    years_experience: 4,
    programming_languages: [skill("Python"), skill("TypeScript")],
    databases: [skill("PostgreSQL")],
    soft_skills: ["Mentoring"],
    previous_roles: [
      { title: "Software Engineer", organization: "Acme", start_date: "2022-03", end_date: null, is_current: true, employment_type: "full_time" },
    ],
    internships: [{ title: "Data Intern", organization: null, start_date: "2021", end_date: "2021", is_current: false, employment_type: "internship" }],
    education: [{ degree: "BSc", field_of_study: "Computer Science", institution: "TU Berlin", start_year: 2017, graduation_year: 2021, status: "completed" }],
  });
}

describe("Dashboard", () => {
  it("shows loading states first, then the real resume overview", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [RESUME, OLDER], profiles: { [RESUME.id]: fullProfile() } } }));

    const resume = section("Your resume");
    expect(within(resume).getByRole("status")).toHaveTextContent("Loading resumes…");
    expect(resume).toHaveAttribute("aria-busy", "true");

    expect(within(await findActiveResume()).getByText("jane-doe-resume.pdf")).toBeInTheDocument();
    expect(resume).not.toHaveAttribute("aria-busy");
    expect(within(resume).getByText("Resumes uploaded").nextElementSibling).toHaveTextContent("2");
    const steps = within(resume).getByRole("list", { name: "Processing steps" });
    expect(within(steps).getByText("Profile extracted (AI)")).toBeInTheDocument();
    expect(within(steps).getByText("Ready for semantic search")).toBeInTheDocument();
    expect(within(steps).getByText("2 pages · 5,321 characters")).toBeInTheDocument();
    expect(within(resume).getByText(/profile and matches on this page use the active resume/)).toBeInTheDocument();
    // Multiple resumes: all are listed with their own real statuses; the newest is active by default.
    const list = within(resume).getByRole("list", { name: "Your resumes" });
    const [newest, older] = within(list).getAllByRole("listitem");
    expect(newest).toHaveAttribute("aria-current", "true");
    expect(newest).toHaveTextContent("jane-doe-resume.pdf");
    expect(older).not.toHaveAttribute("aria-current");
    expect(older).toHaveTextContent("old-cv.txt");
    expect(older).toHaveTextContent("Profile extracted (AI)");
  });

  it("shows an honest empty state with no resumes, and requests nothing that depends on one", async () => {
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [] } }));

    expect(await screen.findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(within(section("Job matches")).getByText(/appear here once a resume is uploaded/)).toBeInTheDocument();
    expect(within(section("Skills and experience")).getByText(/appear here once a resume is uploaded/)).toBeInTheDocument();
    expect(log.filter((r) => r.path.startsWith("/resumes/"))).toEqual([]);
  });

  it("does not request a profile or matches for a resume whose extraction failed", async () => {
    const failed = resumeFixture({
      extraction_status: "failed",
      extraction_error: "No text could be extracted (scanned PDF?)",
      has_profile: false,
      embedding_status: "pending",
    });
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [failed] } }));

    const active = await findActiveResume();
    expect(within(active).getByText("Extraction failed")).toBeInTheDocument();
    expect(within(active).getByText(/No text could be extracted/)).toBeInTheDocument();
    expect(within(section("Job matches")).getByText(/Profile extraction failed/)).toBeInTheDocument();
    expect(log.filter((r) => r.path.startsWith("/resumes/"))).toEqual([]); // no predictable 409s
  });

  it("renders saved matches with score, company and skills exactly as returned", async () => {
    renderDashboard((A) => ({
      [A]: {
        resumes: [RESUME],
        profiles: { [RESUME.id]: fullProfile() },
        matches: {
          [RESUME.id]: matchResponseFixture(RESUME.id, {
            results: [
              matchResultFixture(),
              matchResultFixture({
                job: { ...matchResultFixture().job, id: 2, title: "Data Engineer", company: "Contoso", location: null, remote_type: "remote" },
                match_score: 64.2,
                matched_required_skills: [],
                matched_preferred_skills: [],
                missing_required_skills: [],
              }),
            ],
          }),
        },
      },
    }));

    const matches = section("Job matches");
    const list = await within(matches).findByRole("list", { name: "Top job matches" });
    const [first, second] = within(list).getAllByRole("article");
    if (!first || !second) throw new Error("expected two matches");

    expect(within(first).getByRole("heading", { name: "Backend Engineer" })).toBeInTheDocument();
    expect(within(first).getByText("Northwind Labs · Berlin · hybrid")).toBeInTheDocument();
    expect(within(first).getByText(byFullText("Match score 82/100"))).toBeInTheDocument(); // 81.6 rounded
    expect(within(first).getByText("Synthetic listing")).toBeInTheDocument();
    const matching = within(first).getByRole("list", { name: "Matching skills for Backend Engineer" });
    expect(within(matching).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["python", "docker"]);
    const missing = within(first).getByRole("list", { name: "Missing required skills for Backend Engineer" });
    expect(missing).toHaveTextContent("postgresql");

    // Optional data that was not returned is simply not shown.
    expect(within(second).getByText(byFullText("Match score 64/100"))).toBeInTheDocument();
    expect(within(second).getByText("Contoso · remote")).toBeInTheDocument();
    expect(within(second).queryByRole("list")).not.toBeInTheDocument();

    expect(within(matches).getByText(/top 2 of 220 candidate jobs/)).toBeInTheDocument();
    expect(within(matches).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/jobs/1", "/jobs/2"]);
  });

  it("offers an explicit, AI-free match run when none exists, and never starts one by itself", async () => {
    const generated = matchResponseFixture(RESUME.id);
    const { log, sessionA } = renderDashboard((A) => ({
      [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() }, generate: generated },
    }));

    const matches = section("Job matches");
    expect(await within(matches).findByRole("heading", { name: "No matches yet" })).toBeInTheDocument();
    expect(within(matches).getByText(/No AI chat call is made/)).toBeInTheDocument();
    expect(requested(log, "POST", "/match")).toEqual([]);

    await userEvent.click(within(matches).getByRole("button", { name: "Find matches" }));

    expect(await within(matches).findByRole("heading", { name: "Backend Engineer" })).toBeInTheDocument();
    expect(requested(log, "POST", "/match")).toEqual([
      {
        method: "POST",
        path: `/resumes/${RESUME.id}/match`,
        session: sessionA,
        body: { limit: 5, apply_profile_filters: true, explain: false },
      },
    ]);
  });

  it("shows a failed match run in the matches section, keeping the action available", async () => {
    renderDashboard((A) => ({
      [A]: {
        resumes: [RESUME],
        profiles: { [RESUME.id]: fullProfile() },
        generate: { status: 409, detail: "resume profile not available (extraction pending)" },
      },
    }));
    const matches = section("Job matches");
    await userEvent.click(await within(matches).findByRole("button", { name: "Find matches" }));

    const alert = await within(matches).findByRole("alert");
    expect(alert).toHaveTextContent("Could not find matches");
    expect(alert).toHaveTextContent("resume profile not available (extraction pending)");
    expect(within(matches).getByRole("button", { name: "Find matches" })).toBeEnabled();
  });

  it("renders the extracted profile and omits what was not extracted", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() } } }));
    const skills = section("Skills and experience");

    expect(await within(skills).findByText("Mid-level · 4 years of experience · Extracted by AI (gemini-3.8-flash)")).toBeInTheDocument();
    expect(within(within(skills).getByRole("list", { name: "Languages" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Python",
      "TypeScript",
    ]);
    expect(within(skills).getByRole("list", { name: "Databases" })).toHaveTextContent("PostgreSQL");
    expect(within(skills).getByRole("list", { name: "Soft skills" })).toHaveTextContent("Mentoring");
    expect(within(skills).queryByRole("list", { name: "Frameworks" })).not.toBeInTheDocument(); // none extracted

    const experience = within(skills).getByRole("list", { name: "Experience" });
    expect(experience).toHaveTextContent("Software Engineer");
    expect(experience).toHaveTextContent(/Acme · Mar 2022 – Present/);
    expect(experience).toHaveTextContent(/Data Intern/);
    expect(experience).toHaveTextContent(/Internship · 2021 – 2021/);
    expect(within(skills).getByRole("list", { name: "Education" })).toHaveTextContent("BSc, Computer Science");
    expect(within(skills).getByRole("list", { name: "Education" })).toHaveTextContent("TU Berlin · 2017 – 2021");
  });

  it("says so when a profile has no skills, experience or education", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: profileFixture(RESUME.id, {}, { extraction_method: "rule_based", model: null }) } } }));
    const skills = section("Skills and experience");
    expect(await within(skills).findByText("No skills were extracted from this resume.")).toBeInTheDocument();
    expect(within(skills).getByText("No roles were extracted.")).toBeInTheDocument();
    expect(within(skills).getByText("No education was extracted.")).toBeInTheDocument();
    expect(within(skills).getByText("Extracted with rule-based parsing")).toBeInTheDocument();
  });
});

describe("Dashboard failures", () => {
  it("shows a load failure with retry, and recovers", async () => {
    let failures = 3; // the initial GET plus the API client's 2 automatic retries
    renderDashboard(
      (A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() } } }),
      [
        http.get(`${TEST_API}/resumes`, () => {
          if (failures > 0) {
            failures -= 1;
            return HttpResponse.json({ detail: "internal server error", request_id: "req-77" }, { status: 500 });
          }
          return HttpResponse.json([RESUME]);
        }),
      ],
    );
    const resume = section("Your resume");
    const alert = await within(resume).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your resumes");
    expect(alert).toHaveTextContent("Reference: req-77");
    expect(within(section("Job matches")).getByText("Available once your resumes load.")).toBeInTheDocument();

    await userEvent.click(within(resume).getByRole("button", { name: "Retry" }));
    expect(within(await findActiveResume()).getByText("jane-doe-resume.pdf")).toBeInTheDocument();
    expect(within(resume).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("explains a rejected session (401) in terms the user can act on", async () => {
    renderDashboard(
      () => ({}),
      [http.get(`${TEST_API}/resumes`, () => HttpResponse.json({ detail: "missing or malformed X-Session-ID header" }, { status: 401 }))],
    );
    const alert = await within(section("Your resume")).findByRole("alert");
    expect(alert).toHaveTextContent("session key was not accepted");
    expect(alert).not.toHaveTextContent("X-Session-ID");
  });

  it("keeps a failure inside its own section", async () => {
    renderDashboard(
      (A) => ({ [A]: { resumes: [RESUME], matches: { [RESUME.id]: matchResponseFixture(RESUME.id) } } }),
      [http.get(`${TEST_API}/resumes/:id/profile`, () => HttpResponse.json({ detail: "boom" }, { status: 400 }))],
    );

    expect(await within(section("Skills and experience")).findByRole("alert")).toHaveTextContent("Could not load your profile");
    expect(await within(section("Job matches")).findByRole("heading", { name: "Backend Engineer" })).toBeInTheDocument();
    expect(within(section("Your resume")).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Dashboard sessions and navigation", () => {
  it("switching session shows only the new session's data, fetched with the new session id", async () => {
    const { log, sessionA, sessionStore } = renderDashboard((A) => ({
      [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() }, matches: { [RESUME.id]: matchResponseFixture(RESUME.id) } },
      [B]: { resumes: [] },
    }));
    expect(await screen.findByRole("heading", { name: "Backend Engineer" })).toBeInTheDocument();

    // Switch through the real Session dialog.
    await userEvent.click(screen.getByRole("button", { name: "Session" }));
    await userEvent.type(screen.getByLabelText("Continue an existing session"), B);
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await userEvent.keyboard("{Escape}");

    expect(sessionStore.get()).toBe(B);
    expect(await screen.findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(screen.queryByText("jane-doe-resume.pdf")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Backend Engineer" })).not.toBeInTheDocument();
    expect(screen.queryByText("Python")).not.toBeInTheDocument();

    const resumeRequests = requested(log, "GET", "/resumes");
    expect(resumeRequests.filter((r) => r.session === sessionA).length).toBeGreaterThan(0);
    const afterSwitch = resumeRequests.slice(resumeRequests.findIndex((r) => r.session === B));
    expect(afterSwitch.every((r) => r.session === B)).toBe(true);
  });

  it("fetches backend health once even though the header and the dashboard both show it", async () => {
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [] } }));
    expect(await screen.findByText("System status")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText("Backend online").length).toBeGreaterThanOrEqual(2));
    expect(requested(log, "GET", "/health")).toHaveLength(1);
    expect(requested(log, "GET", "/health")[0]?.session).toBeNull(); // public endpoint
  });

  it("quick actions link only to things that exist, and label future features as upcoming", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [] } }));
    const actions = section("Quick actions");

    const available = within(actions).getByRole("list", { name: "Available actions" });
    expect(within(available).getByRole("button", { name: /Upload a resume/ })).toBeEnabled();
    const links = within(available).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/jobs", "#matches", "#system-status"]);
    for (const link of links.slice(1)) {
      const target = document.getElementById(link.getAttribute("href")!.slice(1));
      expect(target).not.toBeNull();
    }

    const upcoming = within(actions).getByRole("list", { name: "Upcoming features" });
    expect(upcoming).not.toHaveTextContent("Upload a resume"); // it works now
    expect(upcoming).not.toHaveTextContent("Discover jobs"); // it works now
    expect(upcoming).toHaveTextContent("Career assistant");
    expect(within(upcoming).queryByRole("link")).not.toBeInTheDocument();
    expect(within(upcoming).queryByRole("button")).not.toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  });
});
