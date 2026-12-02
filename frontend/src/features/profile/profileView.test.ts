// @vitest-environment node
import { describe, expect, it } from "vitest";

import { formatPeriod, formatYearMonth, joinDefined } from "../../lib/format";
import { skill } from "../../test/fixtures";
import { educationEntries, experienceEntries, experienceSummary, skillGroups } from "./profileView";

describe("skillGroups", () => {
  it("keeps only non-empty groups, in a fixed order, de-duplicated", () => {
    const groups = skillGroups({
      frameworks: [skill("FastAPI")],
      programming_languages: [skill("Python"), skill("Python"), skill("  ")],
      soft_skills: ["Mentoring", "Mentoring"],
      databases: [],
    });
    expect(groups).toEqual([
      { label: "Languages", skills: ["Python"] },
      { label: "Frameworks", skills: ["FastAPI"] },
      { label: "Soft skills", skills: ["Mentoring"] },
    ]);
  });

  it("returns nothing for an empty profile (no invented skills)", () => {
    expect(skillGroups({})).toEqual([]);
  });
});

describe("experienceEntries", () => {
  it("lists roles then internships with only the extracted details", () => {
    const entries = experienceEntries({
      previous_roles: [{ title: "Engineer", organization: "Acme", start_date: "2022-03", end_date: null, is_current: true, employment_type: "full_time" }],
      internships: [{ title: "Intern", is_current: false, employment_type: "internship" }],
    });
    expect(entries).toEqual([
      { key: "r0", title: "Engineer", detail: "Acme", period: expect.stringMatching(/2022 – Present$/) },
      { key: "i0", title: "Intern", detail: "Internship", period: null },
    ]);
  });
});

describe("educationEntries", () => {
  it("combines degree and field, and skips entries with nothing identifiable", () => {
    const entries = educationEntries({
      education: [
        { degree: "MSc", field_of_study: "AI", institution: "ETH", graduation_year: 2025, status: "in_progress" },
        { institution: "Open University", status: "unknown" },
        { status: "unknown" },
      ],
    });
    expect(entries).toEqual([
      { key: "e0", title: "MSc, AI", detail: "ETH · 2025 · In progress" },
      { key: "e1", title: "Open University", detail: "" },
    ]);
  });
});

describe("experienceSummary", () => {
  it("uses only the fields that exist", () => {
    expect(experienceSummary({ seniority_level: "senior", years_experience: 1 })).toBe("Senior · 1 year of experience");
    expect(experienceSummary({ years_experience: 0 })).toBe("0 years of experience");
    expect(experienceSummary({ seniority_level: null, years_experience: null })).toBeNull();
  });
});

describe("format helpers", () => {
  it("formats YYYY-MM and passes other extracted values through unchanged", () => {
    expect(formatYearMonth("2024-01")).toMatch(/2024/);
    expect(formatYearMonth("2024-01")).not.toBe("2024-01");
    expect(formatYearMonth("2019")).toBe("2019");
    expect(formatYearMonth("Summer 2019")).toBe("Summer 2019");
    expect(formatYearMonth(null)).toBeNull();
  });

  it("builds periods from whatever dates exist", () => {
    expect(formatPeriod("2019", "2021", false)).toBe("2019 – 2021");
    expect(formatPeriod("2019", null, false)).toBe("Since 2019");
    expect(formatPeriod(null, "2021", false)).toBe("Until 2021");
    expect(formatPeriod(null, null, true)).toBe("Current role");
    expect(formatPeriod(null, null, false)).toBeNull();
  });

  it("joins only defined parts", () => {
    expect(joinDefined(["a", null, undefined, "", 0, "b"])).toBe("a · 0 · b");
  });
});
