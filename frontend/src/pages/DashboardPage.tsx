import { Upload } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { PageHeader, PageStack } from "../components/layout/Page";
import { SectionCard } from "../components/layout/SectionCard";
import { Button, buttonClasses } from "../components/ui/Button";
import { RequiresProfile } from "../features/dashboard/RequiresProfile";
import { QuickActions } from "../features/dashboard/QuickActions";
import { HealthStatus } from "../features/health/HealthStatus";
import { MatchesOverview } from "../features/matches/MatchesOverview";
import { ProfileOverview } from "../features/profile/ProfileOverview";
import { ResumeOverview } from "../features/resumes/ResumeOverview";
import { useUploadResume } from "../features/resumes/resumeMutations";
import { useActiveResume } from "../features/resumes/activeResume";
import { ResumeUploadDialog } from "../features/resumes/ResumeUploadDialog";

/**
 * The dashboard composes independent feature sections. Data flow:
 *   GET /resumes -> active resume (selected, else newest) -> if its profile was extracted:
 *                                         GET /resumes/{id}/profile and GET /resumes/{id}/matches
 * Health comes from the shared health query (the header uses it too), so it is fetched once.
 * Every section shows real backend data or an explicit loading / empty / error state.
 *
 * The upload mutation lives here (not in the dialog) so closing the dialog never drops an upload
 * in progress, and the resume section can show it. The page is remounted on a session switch
 * (AppShell keys it by session), and useSessionMutation drops a late result from the old session.
 */
export function DashboardPage() {
  const { resumes, active, select } = useActiveResume();
  const upload = useUploadResume();
  const [uploadOpen, setUploadOpen] = useState(false);
  const openUpload = () => setUploadOpen(true);

  return (
    <PageStack>
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="Your resume, extracted profile and best-fitting jobs, from live backend data."
      />

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <SectionCard
            id="resume"
            title="Your resume"
            busy={resumes.isPending}
            actions={
              active.status === "ready" && (
                <Button variant="secondary" size="sm" onClick={openUpload} disabled={upload.isPending}>
                  <Upload aria-hidden="true" />
                  Upload new
                </Button>
              )
            }
          >
            <ResumeOverview
              query={resumes}
              active={active}
              onSelect={select}
              onUpload={openUpload}
              uploadingFileName={upload.isPending ? upload.input?.name : undefined}
            />
          </SectionCard>

          <SectionCard
            id="matches"
            title="Job matches"
            description="The best-fitting jobs for the active resume, scored 0–100."
          >
            <RequiresProfile active={active} noResumeText="Job matches appear here once a resume is uploaded.">
              {(resume) => <MatchesOverview resume={resume} />}
            </RequiresProfile>
          </SectionCard>

          <SectionCard
            id="skills"
            title="Skills and experience"
            description="As extracted from the active resume."
            actions={
              <Link to="/profile" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                View full profile
              </Link>
            }
          >
            <RequiresProfile active={active} noResumeText="Your skills, experience and education appear here once a resume is uploaded.">
              {(resume) => <ProfileOverview resume={resume} />}
            </RequiresProfile>
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="Quick actions">
            <QuickActions onUpload={openUpload} uploading={upload.isPending} />
          </SectionCard>
          <div id="system-status" className="scroll-mt-24">
            <HealthStatus variant="detailed" />
          </div>
        </div>
      </div>
      <ResumeUploadDialog open={uploadOpen} onOpenChange={setUploadOpen} upload={upload} />
    </PageStack>
  );
}
