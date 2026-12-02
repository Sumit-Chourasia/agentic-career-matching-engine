import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Link } from "react-router";

import { ApiError } from "../api/errors";
import type { ResumeOut } from "../api/types";
import { PageHeader, PageStack } from "../components/layout/Page";
import { PageSkeleton } from "../components/layout/PageSkeleton";
import { SectionCard } from "../components/layout/SectionCard";
import { buttonClasses } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { EducationSection } from "../features/profile/EducationSection";
import { ExperienceSection } from "../features/profile/ExperienceSection";
import { PreferencesSection } from "../features/profile/PreferencesSection";
import { ProjectsSection } from "../features/profile/ProjectsSection";
import { SkillsSection } from "../features/profile/SkillsSection";
import { SummarySection } from "../features/profile/SummarySection";
import { ResumeProcessingStatus } from "../features/resumes/ResumeProcessingStatus";
import { useActiveResume } from "../features/resumes/activeResume";
import { ActiveResumePicker } from "../features/resumes/ActiveResumePicker";
import { hasExtractedProfile, resumeKeys, useResumeProfile } from "../features/resumes/resumeQueries";
import { useSession } from "../session/SessionProvider";

/** Plain-language copy for the profile request's expected failure modes. */
function profileErrorCopy(error: Error): { title: string; message?: string } {
  if (error instanceof ApiError && error.status === 404) {
    return { title: "This resume no longer exists", message: "It may have been deleted. Retry to load your current resumes." };
  }
  if (error instanceof ApiError && error.status === 409) {
    return {
      title: "The profile is not available",
      message: "The resume's extraction state changed since this page loaded. Retry to see its current status.",
    };
  }
  return { title: "Could not load your profile" };
}

function ProfileContent({ resume }: { resume: ResumeOut }) {
  const query = useResumeProfile(resume);
  const queryClient = useQueryClient();
  const { sessionId } = useSession();

  if (query.isPending) return <PageSkeleton label="Loading profile…" />;
  if (query.isError) {
    const copy = profileErrorCopy(query.error);
    return (
      <ErrorState
        title={copy.title}
        message={copy.message}
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => {
          // 404/409 mean the resume list itself is stale: refresh it as well as the profile.
          void queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) });
          void query.refetch();
        }}
      />
    );
  }

  const { profile } = query.data;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-3">
        <SectionCard id="summary" title="Summary">
          <SummarySection data={query.data} resume={resume} />
        </SectionCard>
      </div>
      <div className="space-y-6 lg:col-span-2">
        <SectionCard id="skills" title="Skills" description="Grouped as extracted. Open “Show evidence” to see the resume text behind each skill.">
          <SkillsSection profile={profile} />
        </SectionCard>
        <SectionCard id="experience" title="Experience">
          <ExperienceSection profile={profile} />
        </SectionCard>
        <SectionCard id="projects" title="Projects">
          <ProjectsSection profile={profile} />
        </SectionCard>
      </div>
      <div className="space-y-6">
        <SectionCard id="preferences" title="Job preferences">
          <PreferencesSection profile={profile} />
        </SectionCard>
        <SectionCard id="education" title="Education & certifications">
          <EducationSection profile={profile} />
        </SectionCard>
      </div>
    </div>
  );
}

/**
 * The candidate profile extracted from the active resume (GET /resumes -> selected, else newest ->
 * GET /resumes/{id}/profile once extraction has succeeded). Every value shown comes from that
 * response; missing values are reported as missing. Queries are session-keyed and the page is
 * remounted on a session switch (AppShell), so nothing carries over between sessions.
 */
export function ProfilePage() {
  const { resumes, active, select } = useActiveResume();

  let body;
  switch (active.status) {
    case "loading":
      body = <PageSkeleton label="Loading profile…" />;
      break;
    case "error":
      body = (
        <ErrorState
          title="Could not load your resumes"
          error={resumes.error}
          onRetry={() => void resumes.refetch()}
          retrying={resumes.isFetching}
        />
      );
      break;
    case "none":
      body = (
        <EmptyState
          icon={FileText}
          title="No resume yet"
          description="Your profile is built from an uploaded resume. Upload a PDF or TXT resume from the dashboard to see your skills, experience and education here."
          action={
            <Link to="/" className={buttonClasses()}>
              Go to the dashboard to upload
            </Link>
          }
        />
      );
      break;
    case "ready":
      // Keyed by resume: switching the active resume starts its view (and any error/retry state) fresh.
      body = hasExtractedProfile(active.resume) ? (
        <ProfileContent key={active.resume.id} resume={active.resume} />
      ) : (
        <SectionCard
          title="Profile not available yet"
          description={`The selected resume (${active.resume.filename}) has no extracted profile. Its processing status is below.`}
        >
          <ResumeProcessingStatus key={active.resume.id} resume={active.resume} showActions />
        </SectionCard>
      );
      break;
  }

  const list = resumes.data ?? [];
  const picker =
    active.status === "ready" && list.length > 1 ? (
      <ActiveResumePicker resumes={list} activeId={active.resume.id} onSelect={select} />
    ) : undefined;
  return (
    <PageStack>
      <PageHeader
        eyebrow="Candidate"
        title="Your profile"
        description={
          active.status === "ready"
            ? `Everything extracted from ${active.resume.filename}, with the evidence behind each skill.`
            : "Everything extracted from your resume, with the evidence behind each skill."
        }
        actions={picker}
      />
      {body}
    </PageStack>
  );
}
