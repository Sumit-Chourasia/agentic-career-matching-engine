import type { CandidateProfile, Education, Position, ProfileSkill } from "../../api/types";
import { formatPeriod, joinDefined } from "../../lib/format";

/**
 * Turns the extracted CandidateProfile into display rows. Only data present in the profile is
 * used: empty groups are dropped, missing fields are left out, nothing is inferred.
 */

export interface SkillGroup {
  label: string;
  skills: string[];
}

const SKILL_GROUPS: [label: string, pick: (p: CandidateProfile) => ProfileSkill[] | undefined][] = [
  ["Languages", (p) => p.programming_languages],
  ["Frameworks", (p) => p.frameworks],
  ["Databases", (p) => p.databases],
  ["Cloud", (p) => p.cloud_platforms],
  ["Developer tools", (p) => p.developer_tools],
  ["Other technical", (p) => p.technical_skills],
];

export function skillGroups(profile: CandidateProfile): SkillGroup[] {
  const groups = SKILL_GROUPS.map(([label, pick]) => ({
    label,
    skills: [...new Set((pick(profile) ?? []).map((s) => s.name.trim()).filter(Boolean))],
  }));
  const soft = [...new Set((profile.soft_skills ?? []).map((s) => s.trim()).filter(Boolean))];
  return [...groups, { label: "Soft skills", skills: soft }].filter((g) => g.skills.length > 0);
}

export interface ExperienceEntry {
  key: string;
  title: string;
  /** "Organization · Internship", whichever parts were extracted. */
  detail: string;
  period: string | null;
}

function toEntry(position: Position, index: number, internship: boolean): ExperienceEntry {
  return {
    key: `${internship ? "i" : "r"}${index}`,
    title: position.title,
    detail: joinDefined([position.organization, internship ? "Internship" : null]),
    period: formatPeriod(position.start_date, position.end_date, position.is_current),
  };
}

/** Roles, then internships, in the order the resume lists them. */
export function experienceEntries(profile: CandidateProfile): ExperienceEntry[] {
  return [
    ...(profile.previous_roles ?? []).map((p, i) => toEntry(p, i, false)),
    ...(profile.internships ?? []).map((p, i) => toEntry(p, i, true)),
  ];
}

export interface EducationEntry {
  key: string;
  title: string;
  detail: string;
}

function educationTitle(e: Education): string | null {
  if (e.degree && e.field_of_study) return `${e.degree}, ${e.field_of_study}`;
  return e.degree ?? e.field_of_study ?? null;
}

export function educationEntries(profile: CandidateProfile): EducationEntry[] {
  return (profile.education ?? []).flatMap((e, i) => {
    const title = educationTitle(e) ?? e.institution;
    if (!title) return []; // nothing identifiable was extracted
    const years =
      e.start_year && e.graduation_year ? `${e.start_year} – ${e.graduation_year}` : (e.graduation_year ?? e.start_year ?? null);
    return [
      {
        key: `e${i}`,
        title,
        detail: joinDefined([
          title === e.institution ? null : e.institution,
          years,
          e.status === "in_progress" ? "In progress" : null,
        ]),
      },
    ];
  });
}

export const SENIORITY_LABEL: Record<NonNullable<CandidateProfile["seniority_level"]>, string> = {
  intern: "Intern",
  junior: "Junior",
  mid: "Mid-level",
  senior: "Senior",
  staff: "Staff",
};

/** "Senior · 6 years of experience", or null if neither was extracted. */
export function experienceSummary(profile: CandidateProfile): string | null {
  const years = profile.years_experience;
  const summary = joinDefined([
    profile.seniority_level ? SENIORITY_LABEL[profile.seniority_level] : null,
    years !== null && years !== undefined ? `${years} year${years === 1 ? "" : "s"} of experience` : null,
  ]);
  return summary || null;
}
