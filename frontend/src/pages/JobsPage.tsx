import { SearchX } from "lucide-react";
import { useRef } from "react";

import type { SearchRequest } from "../api/types";
import { PageHeader, PageStack } from "../components/layout/Page";
import { SectionCard } from "../components/layout/SectionCard";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { Field, Select } from "../components/ui/Input";
import { SkeletonText } from "../components/ui/Skeleton";
import { JobCard } from "../features/jobs/JobCard";
import { useJobSearchResults } from "../features/jobs/jobQueries";
import { JobSearchForm } from "../features/jobs/JobSearchForm";
import { useJobSearch } from "../features/jobs/jobSearchState";
import { SearchSummary } from "../features/jobs/SearchSummary";
import { buildSearchRequest, PAGE_SIZE } from "../features/jobs/searchRequest";
import { useActiveResume } from "../features/resumes/activeResume";
import { ActiveResumePicker } from "../features/resumes/ActiveResumePicker";
import { hasExtractedProfile } from "../features/resumes/resumeQueries";

function isSort(value: string): value is SearchRequest["sort"] {
  return value === "relevance" || value === "date" || value === "salary";
}

/**
 * Job search. One endpoint does everything: POST /jobs/search with no text and no filters lists
 * jobs too, so GET /jobs is not needed. With an extracted resume the ranking is personal.
 */
export function JobsPage() {
  const { search, update } = useJobSearch();
  const { resumes, active, select } = useActiveResume();
  const resultsRef = useRef<HTMLDivElement>(null);

  const resume = active.status === "ready" ? active.resume : null;
  const resumeId = search.useResume && resume && hasExtractedProfile(resume) ? resume.id : null;
  const personal = resumeId !== null;
  // Wait for the resume list, so the page does not search once without and once with a resume.
  const ready = !search.useResume || active.status !== "loading";

  const body = buildSearchRequest(search.criteria, { sort: search.sort, page: search.page, resumeId });
  const results = useJobSearchResults(body, ready);

  function goTo(page: number) {
    update({ page });
    resultsRef.current?.focus();
  }

  let context;
  if (!search.useResume) context = "Searching without a resume: results are not matched to you.";
  else if (active.status === "loading") context = "Loading your resumes…";
  else if (active.status === "error") context = "Your resumes could not be loaded, so results are not matched to you.";
  else if (!resume) context = "You have no resume yet, so results are not matched to you.";
  else if (!personal) context = `${resume.filename} has no extracted profile, so results are not matched to you.`;
  else context = `Ranked for ${resume.filename}. If you also type keywords, they decide relevance and your resume decides the skills match.`;

  return (
    <PageStack>
      <PageHeader eyebrow="Jobs" title="Discover jobs" description="Search and filter every listing." />

      <SectionCard title="Your resume">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-fg-muted">{context}</p>
          {resume && (
            <ActiveResumePicker
              resumes={resumes.data ?? []}
              activeId={resume.id}
              onSelect={(id) => {
                select(id);
                update({ useResume: true, page: 1 });
              }}
              noResume={{
                label: "Search without a resume",
                selected: !search.useResume,
                onSelect: () => update({ useResume: false, page: 1 }),
              }}
            />
          )}
          {active.status === "error" && (
            <Button variant="secondary" size="sm" onClick={() => void resumes.refetch()} loading={resumes.isFetching}>
              Retry
            </Button>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Search and filters">
        <JobSearchForm applied={search.criteria} onSearch={(criteria) => update({ criteria, page: 1 })} />
      </SectionCard>

      <SectionCard
        title="Results"
        busy={results.isPending}
        actions={
          <Field label="Sort by" className="w-36">
            {(p) => (
              <Select
                {...p}
                value={search.sort}
                onChange={(e) => {
                  if (isSort(e.target.value)) update({ sort: e.target.value, page: 1 });
                }}
              >
                <option value="relevance">Relevance</option>
                <option value="date">Newest</option>
                <option value="salary">Salary</option>
              </Select>
            )}
          </Field>
        }
      >
        <div ref={resultsRef} tabIndex={-1} className="focus:outline-none">
          <Results
            results={results}
            personal={personal}
            page={search.page}
            onPage={goTo}
          />
        </div>
      </SectionCard>
    </PageStack>
  );
}

function Results({
  results,
  personal,
  page,
  onPage,
}: {
  results: ReturnType<typeof useJobSearchResults>;
  personal: boolean;
  page: number;
  onPage: (page: number) => void;
}) {
  if (results.isPending) {
    return (
      <div>
        <span className="sr-only" role="status">
          Searching jobs…
        </span>
        <SkeletonText lines={6} />
      </div>
    );
  }
  if (results.isError) {
    return (
      <ErrorState
        variant="inline"
        title="The search failed"
        error={results.error}
        onRetry={() => void results.refetch()}
        retrying={results.isFetching}
      />
    );
  }

  const data = results.data;
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  return (
    <div className="space-y-4">
      <SearchSummary data={data} personal={personal} />
      {data.results.length === 0 ? (
        <EmptyState
          icon={SearchX}
          headingLevel="h3"
          title="No jobs found"
          description={page > 1 ? "This page is empty." : "Try fewer filters or different words."}
          action={page > 1 && <Button onClick={() => onPage(1)}>Go to the first page</Button>}
          className="py-6"
        />
      ) : (
        <>
          <p role="status" className="text-sm text-fg-muted">
            {data.total} {data.total === 1 ? "job" : "jobs"} · page {page} of {pages}
          </p>
          <ol aria-label="Job results" className="divide-y divide-line">
            {data.results.map((r) => (
              <li key={r.job.id}>
                <JobCard result={r} personal={personal} />
              </li>
            ))}
          </ol>
        </>
      )}
      {pages > 1 && (
        <nav aria-label="Result pages" className="flex items-center justify-between gap-3">
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            Previous
          </Button>
          <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
            Next
          </Button>
        </nav>
      )}
    </div>
  );
}
