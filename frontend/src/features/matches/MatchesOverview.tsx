import { RefreshCw, Search, Target } from "lucide-react";

import type { MatchResponse, ResumeOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { formatDate } from "../../lib/format";
import { useGenerateMatches, useLatestMatches } from "./matchQueries";
import { MatchItem } from "./MatchItem";

const MODE_LABEL: Record<MatchResponse["mode"], string> = {
  semantic: "semantic and skills ranking",
  lexical: "keyword and skills ranking",
  filter_only: "filter-only ranking",
};

const COST_NOTE = "Ranks jobs with the backend's scoring model. No AI chat call is made.";

/**
 * Section C for a resume with an extracted profile: the latest saved match run, or an explicit
 * button to create one. Nothing is generated automatically.
 */
export function MatchesOverview({ resume }: { resume: ResumeOut }) {
  const matches = useLatestMatches(resume.id, true);
  const generate = useGenerateMatches();
  const run = () => generate.mutate(resume.id);

  const generateError = generate.isError && (
    <ErrorState variant="inline" title="Could not find matches" error={generate.error} className="mb-4" />
  );

  if (matches.isPending) {
    return (
      <div>
        <span className="sr-only" role="status">
          Loading matches…
        </span>
        <SkeletonText lines={4} />
      </div>
    );
  }
  if (matches.isError) {
    return (
      <ErrorState
        variant="inline"
        title="Could not load your matches"
        error={matches.error}
        onRetry={() => void matches.refetch()}
        retrying={matches.isFetching}
      />
    );
  }

  const data = matches.data;
  if (data === null) {
    return (
      <>
        {generateError}
        <EmptyState
          icon={Target}
          headingLevel="h3"
          title="No matches yet"
          description={`Find the jobs that best fit “${resume.filename}”. ${COST_NOTE}`}
          action={
            <Button onClick={run} loading={generate.isPending}>
              {!generate.isPending && <Search aria-hidden="true" />}
              {generate.isPending ? "Finding matches…" : "Find matches"}
            </Button>
          }
          className="py-6"
        />
      </>
    );
  }

  return (
    <div>
      {generateError}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-fg-subtle">
          Generated {formatDate(data.generated_at)} using {MODE_LABEL[data.mode]} · top {data.results.length} of{" "}
          {data.total_candidates} candidate jobs
        </p>
        <Button variant="secondary" size="sm" onClick={run} loading={generate.isPending}>
          {!generate.isPending && <RefreshCw aria-hidden="true" />}
          {generate.isPending ? "Refreshing…" : "Refresh matches"}
        </Button>
      </div>

      {data.results.length === 0 ? (
        <div className="mt-4 text-sm text-fg-muted">
          <p>No jobs passed the filters derived from your profile.</p>
          {data.filter_notes.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
              {data.filter_notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <ol aria-label="Top job matches" className="mt-2 divide-y divide-line">
          {data.results.map((result) => (
            <li key={result.job.id}>
              <MatchItem result={result} />
            </li>
          ))}
        </ol>
      )}

      {data.warnings.length > 0 && (
        <ul aria-label="Matching notes" className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-fg-muted">
          {data.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
