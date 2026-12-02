import type { SearchFilters, SearchRequest } from "../../api/types";

/** What the user typed and ticked. Text fields stay strings until the request is built. */
export interface SearchCriteria {
  query: string;
  location: string;
  includeRemoteInLocation: boolean;
  remoteOnly: boolean;
  remoteTypes: NonNullable<SearchFilters["remote_types"]>;
  minSalary: string;
  includeUnknownSalary: boolean;
  seniority: NonNullable<SearchFilters["seniority"]>;
  employmentTypes: NonNullable<SearchFilters["employment_types"]>;
  /** Comma-separated. */
  technologies: string;
  technologyMatch: SearchFilters["technology_match"];
}

export const EMPTY_CRITERIA: SearchCriteria = {
  query: "",
  location: "",
  includeRemoteInLocation: true,
  remoteOnly: false,
  remoteTypes: [],
  minSalary: "",
  includeUnknownSalary: false,
  seniority: [],
  employmentTypes: [],
  technologies: "",
  technologyMatch: "any",
};

export const PAGE_SIZE = 10;

export type CriteriaErrors = Partial<Record<"query" | "location" | "minSalary" | "technologies", string>>;

export function parseTechnologies(value: string): string[] {
  return [...new Set(value.split(",").map((t) => t.trim()).filter(Boolean))];
}

/** The backend's own limits (backend/app/schemas/search.py), checked early to save a round trip. */
export function validateCriteria(c: SearchCriteria): CriteriaErrors {
  const errors: CriteriaErrors = {};
  if (c.query.trim().length > 500) errors.query = "Use at most 500 characters.";
  const location = c.location.trim();
  if (location.length === 1) errors.location = "Type at least 2 characters.";
  if (location.length > 100) errors.location = "Use at most 100 characters.";
  const salary = c.minSalary.trim();
  if (salary && (!/^\d+$/.test(salary) || Number(salary) > 2_000_000)) {
    errors.minSalary = "Enter a whole number from 0 to 2,000,000.";
  }
  if (parseTechnologies(c.technologies).length > 20) errors.technologies = "Use at most 20 technologies.";
  return errors;
}

/** Builds POST /jobs/search. Only call with criteria that passed validateCriteria. */
export function buildSearchRequest(
  c: SearchCriteria,
  options: { sort: SearchRequest["sort"]; page: number; resumeId: string | null },
): SearchRequest {
  return {
    query: c.query.trim() || null,
    filters: {
      location: c.location.trim() || null,
      location_includes_remote: c.includeRemoteInLocation,
      // The API rejects remote_only together with other remote types, so only one is ever sent.
      remote_only: c.remoteOnly,
      remote_types: !c.remoteOnly && c.remoteTypes.length > 0 ? c.remoteTypes : null,
      min_salary: c.minSalary.trim() ? Number(c.minSalary.trim()) : null,
      include_unknown_salary: c.includeUnknownSalary,
      seniority: c.seniority.length > 0 ? c.seniority : null,
      employment_types: c.employmentTypes.length > 0 ? c.employmentTypes : null,
      technologies: parseTechnologies(c.technologies),
      technology_match: c.technologyMatch,
    },
    resume_id: options.resumeId,
    sort: options.sort,
    page: options.page,
    page_size: PAGE_SIZE,
  };
}
