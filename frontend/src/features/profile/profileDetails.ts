import type { CandidateProfile, Position, ProfileSkill, Schemas } from "../../api/types";

/**
 * Pure helpers for the full profile page. Every label below maps an enum value that exists in
 * the generated OpenAPI schema; a missing (null/undefined/"unknown") value maps to null, which
 * the UI then leaves out or reports as "not found". Nothing is inferred or defaulted.
 */

type Labels<T extends string> = Record<T, string | null>;

export const EMPLOYMENT_LABEL: Labels<Position["employment_type"]> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  internship: "Internship",
  freelance: "Freelance",
  unknown: null,
};

export const PROJECT_CONTEXT_LABEL: Labels<Schemas["Project"]["context"]> = {
  professional: "Professional",
  academic: "Academic",
  personal: "Personal",
  hackathon: "Hackathon",
  open_source: "Open source",
  unknown: null,
};

export const SKILL_CONTEXT_LABEL: Labels<NonNullable<ProfileSkill["contexts"]>[number]> = {
  professional: "Professional work",
  internship: "Internship",
  academic: "Academic",
  personal_project: "Personal project",
  skills_section: "Skills section",
  certification: "Certification",
  other: null,
};

export const REMOTE_LABEL: Record<NonNullable<CandidateProfile["remote_preference"]>, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
  any: "Open to any arrangement",
};

export interface SkillSection {
  label: string;
  skills: ProfileSkill[];
}

const SKILL_SECTIONS: [label: string, pick: (p: CandidateProfile) => ProfileSkill[] | undefined][] = [
  ["Programming languages", (p) => p.programming_languages],
  ["Frameworks & libraries", (p) => p.frameworks],
  ["Databases", (p) => p.databases],
  ["Cloud platforms", (p) => p.cloud_platforms],
  ["Developer tools", (p) => p.developer_tools],
  ["Other technical skills", (p) => p.technical_skills],
];

/**
 * Evidence-carrying skill groups, non-empty only, each de-duplicated by the backend's
 * normalized_name (keeping the stronger record: stated beats inferred, as the backend ranks them).
 */
export function skillSections(profile: CandidateProfile): SkillSection[] {
  return SKILL_SECTIONS.map(([label, pick]) => {
    const byName = new Map<string, ProfileSkill>();
    for (const skill of pick(profile) ?? []) {
      const key = skill.normalized_name || skill.name.toLowerCase();
      const current = byName.get(key);
      if (!current || (current.evidence_type === "inferred" && skill.evidence_type === "explicitly_stated")) {
        byName.set(key, skill);
      }
    }
    return { label, skills: [...byName.values()] };
  }).filter((section) => section.skills.length > 0);
}

export function countEvidence(sections: SkillSection[]): { stated: number; inferred: number } {
  const all = sections.flatMap((s) => s.skills);
  const stated = all.filter((s) => s.evidence_type === "explicitly_stated").length;
  return { stated, inferred: all.length - stated };
}

/** Strings as extracted, trimmed, de-duplicated, empties dropped. */
export function cleanList(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((v) => v.trim()).filter(Boolean))];
}

/**
 * Years of experience, distinguishing "not determined" (null/undefined) from a real 0.
 * Returns null when the profile has no value: the UI shows "Not determined", never "0 years".
 */
export function yearsOfExperience(profile: CandidateProfile): { text: string; basis: string | null; evidence: string | null } | null {
  const years = profile.years_experience;
  if (years === null || years === undefined) return null;
  const basis =
    profile.years_experience_basis === "computed_from_roles"
      ? "Calculated from the dates of the listed roles"
      : profile.years_experience_basis === "explicitly_stated"
        ? "As stated in the resume"
        : null;
  return {
    text: years < 1 && years > 0 ? "Less than 1 year" : `${Number(years.toFixed(1))} year${years === 1 ? "" : "s"}`,
    basis,
    evidence: profile.years_experience_evidence?.trim() || null,
  };
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** The schema documents expected_salary as "Annual USD, only if stated". */
export function formatSalary(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : `${usd.format(value)} per year`;
}

export interface Preference {
  label: string;
  value: string | string[];
}

/** Only the preferences the resume actually states. */
export function preferences(profile: CandidateProfile): Preference[] {
  const result: Preference[] = [];
  const roles = cleanList(profile.target_roles);
  const locations = cleanList(profile.preferred_locations);
  if (roles.length > 0) result.push({ label: "Target roles", value: roles });
  if (locations.length > 0) result.push({ label: "Preferred locations", value: locations });
  if (profile.remote_preference) result.push({ label: "Work arrangement", value: REMOTE_LABEL[profile.remote_preference] });
  const salary = formatSalary(profile.expected_salary);
  if (salary) result.push({ label: "Expected salary", value: salary });
  return result;
}

/** Confidence as reported by extraction, e.g. 0.6 -> "0.6". Shown only with its caveat. */
export function formatConfidence(value: number): string {
  return String(Math.round(value * 100) / 100);
}
