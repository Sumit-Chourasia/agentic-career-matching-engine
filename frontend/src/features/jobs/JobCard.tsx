import { useId } from "react";
import { Link } from "react-router";

import type { RankedJob } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { TagList } from "../../components/ui/TagList";
import { joinDefined } from "../../lib/format";
import { MatchScore } from "../matches/MatchScore";
import { labelOf, salaryText } from "./jobFormat";

/**
 * One search result. Without a resume the backend still returns a number, but it is not a match
 * with the user, so it is not shown as one.
 */
export function JobCard({ result, personal }: { result: RankedJob; personal: boolean }) {
  const titleId = useId();
  const { job } = result;
  const remote = labelOf(job.remote_type);
  const matched = result.matched_skills;
  const missing = personal ? (result.missing_required_skills ?? []) : [];
  return (
    <article aria-labelledby={titleId} className="flex flex-col gap-3 py-5 sm:flex-row sm:gap-5">
      {personal && <MatchScore value={result.match_score} />}
      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={titleId} className="font-semibold text-fg">
            <Link to={`/jobs/${job.id}`} className="rounded-sm hover:text-brand-700 hover:underline">
              {job.title}
            </Link>
          </h3>
          {remote && <Badge tone="brand">{remote}</Badge>}
          {job.is_synthetic && <Badge>Synthetic listing</Badge>}
        </div>
        <p className="text-sm text-fg-muted">
          {joinDefined([job.company, job.location, labelOf(job.seniority), labelOf(job.employment_type)])}
        </p>
        <p className="text-sm font-medium text-fg">{salaryText(job)}</p>
        {matched.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-fg-subtle">{personal ? "Matching skills" : "Matches your search"}</p>
            <TagList items={matched} label={`Matching skills for ${job.title}`} tone="success" max={6} />
          </div>
        )}
        {missing.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-fg-subtle">Missing required skills</p>
            <TagList items={missing} label={`Missing required skills for ${job.title}`} tone="warning" max={6} />
          </div>
        )}
      </div>
    </article>
  );
}
