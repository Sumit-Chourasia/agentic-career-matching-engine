import type { JobOut } from "../../api/types";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Never invents a figure: no salary on the job means "Salary not listed". */
export function salaryText(job: Pick<JobOut, "salary_min" | "salary_max">): string {
  const { salary_min: min, salary_max: max } = job;
  if (min !== null && max !== null) return min === max ? usd.format(min) : `${usd.format(min)} – ${usd.format(max)}`;
  if (min !== null) return `From ${usd.format(min)}`;
  if (max !== null) return `Up to ${usd.format(max)}`;
  return "Salary not listed";
}

export function experienceText(job: Pick<JobOut, "experience_min" | "experience_max">): string {
  const { experience_min: min, experience_max: max } = job;
  if (min !== null && max !== null) return `${min}–${max} years`;
  if (min !== null) return `${min}+ years`;
  if (max !== null) return `Up to ${max} years`;
  return "Not stated";
}

const LABELS: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  internship: "Internship",
  intern: "Intern",
  junior: "Junior",
  mid: "Mid-level",
  senior: "Senior",
  staff: "Staff",
};

/** Friendly name for a backend value; a value we do not know is shown as it is. "unknown" -> null. */
export function labelOf(value: string | null): string | null {
  if (!value || value === "unknown") return null;
  return LABELS[value] ?? value;
}

/** Only real web links: anything else (e.g. "javascript:") is never rendered as a link. */
export function safeWebUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Route parameter -> job id, or null if it cannot be one (PostgreSQL integer range). */
export function parseJobId(value: string | undefined): number | null {
  if (!value || !/^\d{1,10}$/.test(value)) return null;
  const id = Number(value);
  return id >= 1 && id <= 2_147_483_647 ? id : null;
}
