import { useId } from "react";

import type { MatchResult } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { TagList } from "../../components/ui/TagList";
import { joinDefined } from "../../lib/format";

/** Required skills first, then preferred, without duplicates. */
export function matchedSkills(result: MatchResult): string[] {
  return [...new Set([...result.matched_required_skills, ...result.matched_preferred_skills])];
}

/** One ranked job. Scores are the backend's 0-100 match_score, shown rounded, never recomputed. */
export function MatchItem({ result }: { result: MatchResult }) {
  const titleId = useId();
  const { job } = result;
  const score = Math.round(result.match_score);
  const matched = matchedSkills(result);
  return (
    <article aria-labelledby={titleId} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:gap-5">
      <div className="flex shrink-0 items-baseline gap-1 sm:w-20 sm:flex-col sm:items-start sm:gap-0">
        <p className="text-2xl font-semibold tabular-nums text-brand-700">
          <span className="sr-only">Match score </span>
          {score}
          <span className="text-sm font-medium text-fg-subtle">/100</span>
        </p>
        <div className="hidden h-1.5 w-full overflow-hidden rounded-full bg-ink-100 sm:mt-1.5 sm:block" aria-hidden="true">
          <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, Math.max(0, score))}%` }} />
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-2.5">
        <div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 id={titleId} className="font-semibold text-fg">
              {job.title}
            </h3>
            {job.is_synthetic && <Badge tone="neutral">Synthetic listing</Badge>}
          </div>
          <p className="mt-0.5 text-sm text-fg-muted">
            {joinDefined([job.company, job.location, job.remote_type !== "unknown" ? job.remote_type : null])}
          </p>
        </div>
        {matched.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-fg-subtle">Matching skills</p>
            <TagList items={matched} label={`Matching skills for ${job.title}`} tone="success" max={6} />
          </div>
        )}
        {result.missing_required_skills.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-fg-subtle">Missing required skills</p>
            <TagList
              items={result.missing_required_skills}
              label={`Missing required skills for ${job.title}`}
              tone="warning"
              max={6}
            />
          </div>
        )}
      </div>
    </article>
  );
}
