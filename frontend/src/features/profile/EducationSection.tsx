import type { CandidateProfile, Education } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { joinDefined } from "../../lib/format";
import { EmptyNote } from "./ProfileBits";

function educationTitle(e: Education): string | null {
  if (e.degree && e.field_of_study) return `${e.degree}, ${e.field_of_study}`;
  return e.degree ?? e.field_of_study ?? e.institution ?? null;
}

function years(e: Education): string | null {
  if (e.start_year && e.graduation_year) return `${e.start_year} – ${e.graduation_year}`;
  if (e.graduation_year) return e.status === "in_progress" ? `Expected ${e.graduation_year}` : String(e.graduation_year);
  if (e.start_year) return `Since ${e.start_year}`;
  return null;
}

/** Education and certifications as extracted; entries with nothing identifiable are skipped. */
export function EducationSection({ profile }: { profile: CandidateProfile }) {
  const education = (profile.education ?? []).filter((e) => educationTitle(e) !== null);
  const certifications = profile.certifications ?? [];
  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-3 text-sm font-semibold text-fg">Education</h3>
        {education.length === 0 ? (
          <EmptyNote>No education was extracted.</EmptyNote>
        ) : (
          <ul aria-label="Education" className="space-y-3">
            {education.map((e, i) => {
              const title = educationTitle(e) ?? "";
              return (
                <li key={`${i}-${title}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-fg">{title}</p>
                    {e.status === "in_progress" && <Badge tone="brand">In progress</Badge>}
                  </div>
                  <p className="text-sm text-fg-muted">{joinDefined([title === e.institution ? null : e.institution, years(e)])}</p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div>
        <h3 className="mb-3 text-sm font-semibold text-fg">Certifications</h3>
        {certifications.length === 0 ? (
          <EmptyNote>No certifications were extracted.</EmptyNote>
        ) : (
          <ul aria-label="Certifications" className="space-y-3">
            {certifications.map((c, i) => (
              <li key={`${i}-${c.name}`}>
                <p className="font-medium text-fg">{c.name}</p>
                {(c.issuer || c.year) && <p className="text-sm text-fg-muted">{joinDefined([c.issuer, c.year])}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
