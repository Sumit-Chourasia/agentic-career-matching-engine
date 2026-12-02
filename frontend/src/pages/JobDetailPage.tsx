import { ArrowLeft, SearchX } from "lucide-react";
import { Link, useParams } from "react-router";

import { ApiError } from "../api/errors";
import { PageHeader, PageStack } from "../components/layout/Page";
import { PageSkeleton } from "../components/layout/PageSkeleton";
import { SectionCard } from "../components/layout/SectionCard";
import { Badge } from "../components/ui/Badge";
import { buttonClasses } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { RequiresProfile } from "../features/dashboard/RequiresProfile";
import { JobFacts } from "../features/jobs/JobFacts";
import { labelOf, parseJobId } from "../features/jobs/jobFormat";
import { useJob } from "../features/jobs/jobQueries";
import { JobMatchPanel } from "../features/matches/JobMatchPanel";
import { OutreachPanel } from "../features/outreach/OutreachPanel";
import { useActiveResume } from "../features/resumes/activeResume";
import { ActiveResumePicker } from "../features/resumes/ActiveResumePicker";
import { SkillGapPanel } from "../features/skillGap/SkillGapPanel";
import { joinDefined } from "../lib/format";

const BackToJobs = () => (
  <Link to="/jobs" className={buttonClasses({ variant: "secondary", size: "sm" })}>
    <ArrowLeft aria-hidden="true" /> Back to jobs
  </Link>
);

function NotFound() {
  return (
    <EmptyState
      icon={SearchX}
      headingLevel="h1"
      title="Job not found"
      description="This job does not exist, or it was removed."
      action={<BackToJobs />}
    />
  );
}

export function JobDetailPage() {
  const jobId = parseJobId(useParams().jobId);
  return jobId === null ? <NotFound /> : <JobDetail key={jobId} jobId={jobId} />;
}

/**
 * The job itself is public. Match, skill gap and draft belong to the active resume: each panel is
 * keyed by resume, so changing the resume starts it fresh (no old score, text or edited draft).
 */
function JobDetail({ jobId }: { jobId: number }) {
  const job = useJob(jobId);
  const { resumes, active, select } = useActiveResume();

  if (job.isPending) return <PageSkeleton label="Loading job…" />;
  if (job.isError) {
    if (job.error instanceof ApiError && job.error.status === 404) return <NotFound />;
    return (
      <ErrorState
        title="Could not load this job"
        error={job.error}
        onRetry={() => void job.refetch()}
        retrying={job.isFetching}
      />
    );
  }

  const data = job.data;
  const remote = labelOf(data.remote_type);
  const list = resumes.data ?? [];
  return (
    <PageStack>
      <div className="space-y-4">
        <BackToJobs />
        <PageHeader
          eyebrow="Job"
          title={data.title}
          description={joinDefined([data.company, data.location])}
          actions={
            active.status === "ready" && list.length > 1 ? (
              <ActiveResumePicker resumes={list} activeId={active.resume.id} onSelect={select} />
            ) : undefined
          }
        />
        <div className="flex flex-wrap gap-2">
          {remote && <Badge tone="brand">{remote}</Badge>}
          {data.is_synthetic && <Badge>Synthetic listing</Badge>}
        </div>
      </div>

      <SectionCard title="About the job">
        <JobFacts job={data} />
      </SectionCard>
      <SectionCard title="Your match">
        <RequiresProfile active={active} noResumeText="Upload a resume on the dashboard to see how well you match.">
          {(resume) => <JobMatchPanel key={resume.id} resume={resume} jobId={jobId} />}
        </RequiresProfile>
      </SectionCard>
      <SectionCard title="Skill gap" description="Compared by rules, without AI.">
        <RequiresProfile active={active} noResumeText="Upload a resume on the dashboard to see which skills you are missing.">
          {(resume) => <SkillGapPanel key={resume.id} resumeId={resume.id} jobId={jobId} />}
        </RequiresProfile>
      </SectionCard>
      <SectionCard title="Outreach draft" description="Write a message you can edit and copy. Nothing is sent or saved.">
        <RequiresProfile active={active} noResumeText="Upload a resume on the dashboard to write a draft.">
          {(resume) => <OutreachPanel key={resume.id} resumeId={resume.id} jobId={jobId} />}
        </RequiresProfile>
      </SectionCard>
    </PageStack>
  );
}
