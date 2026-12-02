import type { ReactNode } from "react";

import type { ResumeOut } from "../../api/types";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { TagList } from "../../components/ui/TagList";
import { useResumeProfile } from "../resumes/resumeQueries";
import { educationEntries, experienceEntries, experienceSummary, skillGroups } from "./profileView";

const MAX_ROWS = 4;

function Subsection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-fg">{title}</h3>
      {children}
    </div>
  );
}

function Rows({ rows, label }: { rows: { key: string; title: string; detail: string; period?: string | null }[]; label: string }) {
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <>
      <ul aria-label={label} className="space-y-2.5">
        {shown.map((row) => (
          <li key={row.key} className="text-sm">
            <p className="font-medium text-fg">{row.title}</p>
            {(row.detail || row.period) && (
              <p className="text-xs text-fg-muted">{[row.detail, row.period].filter(Boolean).join(" · ")}</p>
            )}
          </li>
        ))}
      </ul>
      {rows.length > shown.length && <p className="mt-2 text-xs text-fg-subtle">+{rows.length - shown.length} more</p>}
    </>
  );
}

/** Section D for a resume with an extracted profile: skills, experience and education as extracted. */
export function ProfileOverview({ resume }: { resume: ResumeOut }) {
  const query = useResumeProfile(resume);

  if (query.isPending) {
    return (
      <div>
        <span className="sr-only" role="status">
          Loading profile…
        </span>
        <SkeletonText lines={4} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <ErrorState
        variant="inline"
        title="Could not load your profile"
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const { profile, extraction_method, model } = query.data;
  const groups = skillGroups(profile);
  const experience = experienceEntries(profile);
  const education = educationEntries(profile);
  const summary = experienceSummary(profile);
  const source =
    extraction_method === "llm" ? `Extracted by AI${model ? ` (${model})` : ""}` : extraction_method === "rule_based" ? "Extracted with rule-based parsing" : null;

  return (
    <div className="space-y-6">
      {(summary || source) && (
        <p className="text-sm text-fg-muted">{[summary, source].filter(Boolean).join(" · ")}</p>
      )}

      <Subsection title="Skills">
        {groups.length === 0 ? (
          <p className="text-sm text-fg-muted">No skills were extracted from this resume.</p>
        ) : (
          <dl className="space-y-3">
            {groups.map((g) => (
              <div key={g.label} className="sm:flex sm:gap-4">
                <dt className="mb-1 shrink-0 text-xs font-medium text-fg-subtle sm:mb-0 sm:w-28 sm:pt-0.5">{g.label}</dt>
                <dd className="min-w-0 flex-1">
                  <TagList items={g.skills} label={g.label} tone="brand" max={12} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Subsection>

      <div className="grid gap-6 md:grid-cols-2">
        <Subsection title="Experience">
          {experience.length === 0 ? (
            <p className="text-sm text-fg-muted">No roles were extracted.</p>
          ) : (
            <Rows rows={experience} label="Experience" />
          )}
        </Subsection>
        <Subsection title="Education">
          {education.length === 0 ? (
            <p className="text-sm text-fg-muted">No education was extracted.</p>
          ) : (
            <Rows rows={education} label="Education" />
          )}
        </Subsection>
      </div>
    </div>
  );
}
