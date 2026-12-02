/**
 * Candidate profile page through the real app (router with the lazily loaded route, shell,
 * providers, API client) with MSW as the backend (test/fakeBackend.tsx). Mocked-backend tests:
 * they prove what the UI does with the documented response shapes.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { ProfileResponse } from "../api/types";
import { renderDashboard, requested, section } from "../test/fakeBackend";
import { profileFixture, resumeFixture } from "../test/fixtures";
import { TEST_API } from "../test/server";

const B = "SessionB_switched_target_01";
const RESUME = resumeFixture();

/** A profile using every documented field, with stated and inferred skills. */
function fullProfile(): ProfileResponse {
  return profileFixture(
    RESUME.id,
    {
      career_summary: "Backend engineer focused on data-heavy Python services.",
      seniority_level: "senior",
      years_experience: 4.5,
      years_experience_basis: "computed_from_roles",
      years_experience_evidence: "2021 – present, Acme",
      primary_stack: ["Python", "PostgreSQL"],
      programming_languages: [
        {
          name: "Python",
          normalized_name: "python",
          evidence: "Python, Go",
          confidence: 0.9,
          evidence_type: "explicitly_stated",
          contexts: ["professional", "skills_section"],
        },
        { name: "Go", normalized_name: "go", evidence: null, confidence: 0.4, evidence_type: "inferred", contexts: [] },
      ],
      frameworks: [
        { name: "FastAPI", normalized_name: "fastapi", evidence: "Built FastAPI services", confidence: 0.8, evidence_type: "explicitly_stated" },
      ],
      soft_skills: ["Mentoring"],
      previous_roles: [
        {
          title: "Senior Backend Engineer",
          organization: "Acme",
          start_date: "2021-04",
          end_date: null,
          is_current: true,
          employment_type: "full_time",
          description: "Led the billing platform.\nCut p95 latency by 40%.",
          technologies: ["Python", "Kafka"],
        },
      ],
      internships: [
        { title: "Data Intern", organization: "Globex", start_date: "2020-06", end_date: "2020-09", is_current: false, employment_type: "internship" },
      ],
      projects: [
        { name: "pg-insights", description: "Query plan visualiser.", technologies: ["TypeScript"], context: "open_source" },
        { name: "Thesis prototype", context: "unknown" },
      ],
      education: [
        { degree: "MSc", field_of_study: "Computer Science", institution: "TU Munich", start_year: 2019, graduation_year: 2021, status: "completed" },
      ],
      certifications: [{ name: "AWS Solutions Architect", issuer: "Amazon Web Services", year: 2023 }],
      target_roles: ["Staff Engineer"],
      preferred_locations: ["Berlin", "Remote EU"],
      remote_preference: "hybrid",
      expected_salary: 120000,
    },
    { warnings: ["Ignored 1 line(s) that looked like instructions to an AI system."] },
  );
}

function renderProfile(profile: ProfileResponse = fullProfile()) {
  return renderDashboard((A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: profile } } }), [], "/profile");
}

describe("full profile", () => {
  it("shows the summary, experience basis, extraction source and warnings", async () => {
    renderProfile();
    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(summary).toHaveTextContent("Backend engineer focused on data-heavy Python services.");
    expect(within(summary).getByText("Senior")).toBeInTheDocument();
    expect(within(summary).getByText("4.5 years")).toBeInTheDocument();
    expect(summary).toHaveTextContent("Calculated from the dates of the listed roles");
    expect(summary).toHaveTextContent("“2021 – present, Acme”");
    expect(summary).toHaveTextContent("AI extraction (gemini-3.8-flash)");
    expect(summary).toHaveTextContent("From jane-doe-resume.pdf");
    expect(within(summary).getByRole("list", { name: "Extraction notes" })).toHaveTextContent("looked like instructions");
  });

  it("marks stated and inferred skills and reveals the evidence on request", async () => {
    renderProfile();
    const skills = await screen.findByRole("region", { name: "Skills" });
    expect(skills).toHaveTextContent("2 stated in the resume");
    expect(skills).toHaveTextContent("1 inferred from context");
    expect(within(skills).getByRole("list", { name: "Primary stack" })).toHaveTextContent("PythonPostgreSQL");

    const languages = within(skills).getByRole("list", { name: "Programming languages" });
    const [python, go] = within(languages).getAllByRole("listitem");
    expect(python).toHaveTextContent("Python, stated in resume");
    expect(go).toHaveTextContent("Goinferred");
    expect(within(skills).getByRole("list", { name: "Soft skills" })).toHaveTextContent("Mentoring");

    // Evidence is collapsed until asked for.
    const quote = within(skills).getByText("“Python, Go”");
    expect(quote).not.toBeVisible();
    await userEvent.click(within(skills).getByText("Show evidence for 2 skills"));
    expect(quote).toBeVisible();
    const evidence = within(skills).getByRole("list", { name: "Evidence: Programming languages" });
    expect(evidence).toHaveTextContent("Stated in resume · Professional work, Skills section");
    expect(evidence).toHaveTextContent("Extraction confidence: 0.9");
    expect(evidence).toHaveTextContent("Inferred from context");
    expect(evidence).toHaveTextContent("No supporting quote was found in the resume.");
  });

  it("keeps professional roles and internships apart, with details as extracted", async () => {
    renderProfile();
    const experience = await screen.findByRole("region", { name: "Experience" });
    const roles = within(experience).getByRole("list", { name: "Professional experience" });
    const internships = within(experience).getByRole("list", { name: "Internships" });

    expect(within(roles).getByRole("heading", { name: "Senior Backend Engineer" })).toBeInTheDocument();
    expect(roles).toHaveTextContent(/Acme · Apr 2021 – Present/);
    expect(within(roles).getByText("Current")).toBeInTheDocument();
    expect(within(roles).getByText("Full-time")).toBeInTheDocument();
    expect(roles).toHaveTextContent("Cut p95 latency by 40%.");
    expect(within(roles).getByRole("list", { name: "Technologies: Senior Backend Engineer" })).toHaveTextContent("PythonKafka");
    expect(roles).not.toHaveTextContent("Data Intern");

    expect(within(internships).getByRole("heading", { name: "Data Intern" })).toBeInTheDocument();
    expect(internships).toHaveTextContent(/Globex · Jun 2020 – Sept? 2020/); // "Sep"/"Sept" depends on the ICU locale
    expect(internships).not.toHaveTextContent("Senior Backend Engineer");
  });

  it("shows projects, education, certifications and stated preferences", async () => {
    renderProfile();
    const projects = within(await screen.findByRole("region", { name: "Projects" })).getByRole("list", { name: "Projects" });
    const [oss, thesis] = within(projects).getAllByRole("listitem").filter((li) => li.parentElement === projects);
    expect(oss).toHaveTextContent("pg-insights");
    expect(oss).toHaveTextContent("Open source");
    expect(oss).toHaveTextContent("Query plan visualiser.");
    expect(thesis).toHaveTextContent("Thesis prototype");
    expect(thesis).not.toHaveTextContent("Unknown"); // unknown context is simply not labelled

    const education = section("Education & certifications");
    expect(within(education).getByRole("list", { name: "Education" })).toHaveTextContent("MSc, Computer ScienceTU Munich · 2019 – 2021");
    expect(within(education).getByRole("list", { name: "Certifications" })).toHaveTextContent(
      "AWS Solutions ArchitectAmazon Web Services · 2023",
    );

    const prefs = section("Job preferences");
    expect(within(prefs).getByRole("list", { name: "Target roles" })).toHaveTextContent("Staff Engineer");
    expect(within(prefs).getByRole("list", { name: "Preferred locations" })).toHaveTextContent("BerlinRemote EU");
    expect(prefs).toHaveTextContent("Hybrid");
    expect(prefs).toHaveTextContent("$120,000 per year");
  });
});

describe("sparse profile", () => {
  it("reports every missing field honestly, never as zero or a placeholder", async () => {
    renderProfile(profileFixture(RESUME.id, { years_experience: null, seniority_level: null }, { extraction_method: "rule_based", model: null }));
    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(summary).toHaveTextContent("The resume has no career summary.");
    expect(within(summary).getAllByText("Not determined from the resume")).toHaveLength(2);
    expect(summary).toHaveTextContent("Rule-based parsing");
    expect(screen.queryByText(/0 years/)).not.toBeInTheDocument();
    expect(within(summary).queryByRole("list", { name: "Extraction notes" })).not.toBeInTheDocument();

    expect(section("Skills")).toHaveTextContent("No skills were extracted from this resume.");
    expect(section("Experience")).toHaveTextContent("No professional roles were extracted.");
    expect(section("Experience")).toHaveTextContent("No internships were extracted.");
    expect(section("Projects")).toHaveTextContent("No projects were extracted.");
    expect(section("Education & certifications")).toHaveTextContent("No education was extracted.");
    expect(section("Education & certifications")).toHaveTextContent("No certifications were extracted.");
    expect(section("Job preferences")).toHaveTextContent("The resume states no job preferences.");
  });

  it("shows a real zero as zero", async () => {
    renderProfile(profileFixture(RESUME.id, { years_experience: 0, years_experience_basis: "explicitly_stated" }));
    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(within(summary).getByText("0 years")).toBeInTheDocument();
    expect(summary).toHaveTextContent("As stated in the resume");
  });
});

describe("states without a profile", () => {
  it("guides the user to upload when there is no resume", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [] } }), [], "/profile");
    expect(await screen.findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Go to the dashboard to upload" }));
    expect(await screen.findByRole("heading", { name: "Dashboard", level: 1 })).toBeInTheDocument();
  });

  it("shows a failed extraction with a working retry, without requesting the profile first", async () => {
    const failed = resumeFixture({ extraction_status: "failed", extraction_error: "model unavailable", has_profile: false, embedding_status: "pending" });
    const { log } = renderDashboard(
      (A) => ({
        [A]: {
          resumes: [failed],
          extract: resumeFixture(),
          profiles: { [RESUME.id]: profileFixture(RESUME.id, { career_summary: "Recovered after retry." }) },
        },
      }),
      [],
      "/profile",
    );
    const pending = await screen.findByRole("region", { name: "Profile not available yet" });
    expect(pending).toHaveTextContent("Extraction failed");
    expect(requested(log, "GET", "/profile")).toEqual([]); // the backend would answer 409

    await userEvent.click(within(pending).getByRole("button", { name: "Retry extraction" }));
    expect(await screen.findByText("Recovered after retry.")).toBeInTheDocument();
    expect(requested(log, "POST", "/extract")).toHaveLength(1);
  });
});

describe("failures", () => {
  it("shows a load failure with retry, and recovers", async () => {
    let failures = 3; // the initial GET plus the API client's 2 automatic retries
    renderDashboard(
      (A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() } } }),
      [
        http.get(`${TEST_API}/resumes/:id/profile`, () => {
          if (failures-- > 0) return HttpResponse.json({ detail: "internal server error", request_id: "req-9" }, { status: 500 });
          return HttpResponse.json(fullProfile());
        }),
      ],
      "/profile",
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your profile");
    expect(alert).toHaveTextContent("Reference: req-9");
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("region", { name: "Skills" })).toBeInTheDocument();
  });

  it.each([
    [404, "resume not found", "This resume no longer exists"],
    [409, "resume profile not available (extraction failed)", "The profile is not available"],
  ])("explains a %i from the profile endpoint in plain language", async (status, detail, title) => {
    renderDashboard(
      (A) => ({ [A]: { resumes: [RESUME] } }),
      [http.get(`${TEST_API}/resumes/:id/profile`, () => HttpResponse.json({ detail }, { status }))],
      "/profile",
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(title);
    expect(alert).not.toHaveTextContent(detail);
  });
});

describe("navigation and sessions", () => {
  it("reaches the profile from the main navigation and from the dashboard card, and back", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() } } }));
    const nav = screen.getByRole("navigation", { name: "Main" });
    await userEvent.click(within(nav).getByRole("link", { name: "Profile" }));
    expect(await screen.findByRole("heading", { name: "Your profile", level: 1 })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");

    await userEvent.click(within(nav).getByRole("link", { name: "Dashboard" }));
    const skillsCard = await screen.findByRole("region", { name: "Skills and experience" });
    await userEvent.click(within(skillsCard).getByRole("link", { name: "View full profile" }));
    expect(await screen.findByRole("heading", { name: "Your profile", level: 1 })).toBeInTheDocument();
  });

  it("switching session while viewing the profile shows only the new session's state", async () => {
    const { log, sessionA, sessionStore } = renderDashboard(
      (A) => ({ [A]: { resumes: [RESUME], profiles: { [RESUME.id]: fullProfile() } }, [B]: { resumes: [] } }),
      [],
      "/profile",
    );
    expect(await screen.findByText("Backend engineer focused on data-heavy Python services.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Session" }));
    await userEvent.type(screen.getByLabelText("Continue an existing session"), B);
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await userEvent.keyboard("{Escape}");

    expect(sessionStore.get()).toBe(B);
    expect(await screen.findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(screen.queryByText(/data-heavy Python services/)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Skills" })).not.toBeInTheDocument();
    await waitFor(() => expect(requested(log, "GET", "/resumes").some((r) => r.session === B)).toBe(true));
    const all = requested(log, "GET", "/resumes");
    expect(all.slice(all.findIndex((r) => r.session === B)).every((r) => r.session === B)).toBe(true);
    expect(all.some((r) => r.session === sessionA)).toBe(true);
  });
});
