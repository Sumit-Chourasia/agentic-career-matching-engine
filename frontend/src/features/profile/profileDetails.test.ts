// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ProfileSkill } from "../../api/types";
import { cleanList, countEvidence, formatSalary, preferences, skillSections, yearsOfExperience } from "./profileDetails";

const s = (name: string, evidence_type: ProfileSkill["evidence_type"]): ProfileSkill => ({
  name,
  normalized_name: name.toLowerCase(),
  confidence: 0.5,
  evidence_type,
});

describe("skillSections", () => {
  it("keeps non-empty groups and prefers the stated record for a duplicate skill", () => {
    const sections = skillSections({
      programming_languages: [s("Python", "inferred"), s("python", "explicitly_stated"), s("Go", "inferred")],
      databases: [],
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.skills.map((k) => [k.name, k.evidence_type])).toEqual([
      ["python", "explicitly_stated"],
      ["Go", "inferred"],
    ]);
    expect(countEvidence(sections)).toEqual({ stated: 1, inferred: 1 });
  });

  it("is empty for a profile without skills", () => {
    expect(skillSections({})).toEqual([]);
  });
});

describe("yearsOfExperience", () => {
  it("distinguishes unknown (null) from a real zero", () => {
    expect(yearsOfExperience({ years_experience: null })).toBeNull();
    expect(yearsOfExperience({})).toBeNull();
    expect(yearsOfExperience({ years_experience: 0 })?.text).toBe("0 years");
    expect(yearsOfExperience({ years_experience: 0.5 })?.text).toBe("Less than 1 year");
    expect(yearsOfExperience({ years_experience: 1 })?.text).toBe("1 year");
    expect(yearsOfExperience({ years_experience: 6.25 })?.text).toBe("6.3 years");
  });

  it("states the basis and evidence only when present", () => {
    expect(yearsOfExperience({ years_experience: 3, years_experience_basis: "explicitly_stated", years_experience_evidence: " 3+ years " }))
      .toEqual({ text: "3 years", basis: "As stated in the resume", evidence: "3+ years" });
    expect(yearsOfExperience({ years_experience: 3 })).toEqual({ text: "3 years", basis: null, evidence: null });
  });
});

describe("preferences", () => {
  it("lists only what the resume states", () => {
    expect(preferences({})).toEqual([]);
    expect(preferences({ target_roles: [" ", "SRE", "SRE"], remote_preference: null, expected_salary: null })).toEqual([
      { label: "Target roles", value: ["SRE"] },
    ]);
    expect(preferences({ remote_preference: "onsite", expected_salary: 95000 })).toEqual([
      { label: "Work arrangement", value: "On-site" },
      { label: "Expected salary", value: "$95,000 per year" },
    ]);
  });

  it("formats salary only when stated", () => {
    expect(formatSalary(null)).toBeNull();
    expect(formatSalary(undefined)).toBeNull();
    expect(formatSalary(0)).toBe("$0 per year");
  });

  it("cleans lists without inventing entries", () => {
    expect(cleanList(undefined)).toEqual([]);
    expect(cleanList([" a ", "a", ""])).toEqual(["a"]);
  });
});
