// @vitest-environment node
import { describe, expect, it } from "vitest";

import { experienceText, labelOf, parseJobId, safeWebUrl, salaryText } from "./jobFormat";
import { EMPTY_CRITERIA, parseTechnologies, validateCriteria } from "./searchRequest";

describe("job formatting", () => {
  it("never invents a salary or experience", () => {
    expect(salaryText({ salary_min: null, salary_max: null })).toBe("Salary not listed");
    expect(salaryText({ salary_min: 1000, salary_max: null })).toBe("From $1,000");
    expect(salaryText({ salary_min: null, salary_max: 2000 })).toBe("Up to $2,000");
    expect(salaryText({ salary_min: 1000, salary_max: 2000 })).toBe("$1,000 – $2,000");
    expect(experienceText({ experience_min: null, experience_max: null })).toBe("Not stated");
    expect(experienceText({ experience_min: 0, experience_max: null })).toBe("0+ years");
  });

  it("labels known values and leaves others alone", () => {
    expect(["onsite", "unknown", null, "new_value"].map(labelOf)).toEqual(["On-site", null, null, "new_value"]);
  });

  it("links only to real web addresses", () => {
    expect(safeWebUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(["javascript:alert(1)", "not a url", null].map(safeWebUrl)).toEqual([null, null, null]);
  });

  it("accepts only possible job ids", () => {
    expect(parseJobId("42")).toBe(42);
    for (const bad of ["0", "-1", "1.5", "abc", "2147483648", undefined]) expect(parseJobId(bad)).toBeNull();
  });
});

describe("search input", () => {
  it("cleans technologies and checks the backend's limits", () => {
    expect(parseTechnologies(" a, b ,,a")).toEqual(["a", "b"]);
    expect(validateCriteria(EMPTY_CRITERIA)).toEqual({});
    const bad = validateCriteria({
      ...EMPTY_CRITERIA,
      query: "x".repeat(501),
      location: "B",
      minSalary: "2000001",
      technologies: Array.from({ length: 21 }, (_, i) => `t${i}`).join(","),
    });
    expect(Object.keys(bad)).toEqual(["query", "location", "minSalary", "technologies"]);
  });
});
