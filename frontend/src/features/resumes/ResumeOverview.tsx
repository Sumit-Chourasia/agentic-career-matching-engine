import type { UseQueryResult } from "@tanstack/react-query";
import { FileText, Upload } from "lucide-react";
import { useId, useState } from "react";

import type { ResumeOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorState } from "../../components/ui/ErrorState";
import { Skeleton } from "../../components/ui/Skeleton";
import { Spinner } from "../../components/ui/Spinner";
import { formatDate } from "../../lib/format";
import type { ActiveResume } from "./activeResume";
import { DeleteResumeDialog } from "./DeleteResumeDialog";
import { useDeleteResume } from "./resumeMutations";
import { ResumeList } from "./ResumeList";
import { ResumeProcessingStatus } from "./ResumeProcessingStatus";

interface ResumeOverviewProps {
  query: UseQueryResult<ResumeOut[]>;
  active: ActiveResume;
  onSelect: (resumeId: string) => void;
  onUpload: () => void;
  /** Name of the file being uploaded right now, if any (from the page's upload mutation). */
  uploadingFileName?: string | undefined;
}

function ResumeOverviewSkeleton() {
  return (
    <div className="space-y-4">
      <span className="sr-only" role="status">
        Loading resumes…
      </span>
      <Skeleton className="h-8 w-16" />
      <Skeleton className="h-4 w-2/3" />
      <div className="flex gap-2">
        <Skeleton className="h-6 w-32 rounded-full" />
        <Skeleton className="h-6 w-40 rounded-full" />
      </div>
    </div>
  );
}

function UploadInProgress({ fileName }: { fileName: string }) {
  return (
    <p role="status" className="flex items-center gap-2 rounded-control border border-brand-200 bg-brand-50 p-3 text-sm text-brand-800">
      <Spinner className="text-brand-600" />
      <span className="min-w-0 truncate">Uploading and analysing {fileName}…</span>
    </p>
  );
}

/**
 * Section B: the session's resumes. Shows the ACTIVE resume's processing (with deliberate retries),
 * and the full list, where another resume can be made active or a resume deleted.
 */
export function ResumeOverview({ query, active, onSelect, onUpload, uploadingFileName }: ResumeOverviewProps) {
  const deletion = useDeleteResume();
  const [deleteTarget, setDeleteTarget] = useState<ResumeOut | null>(null);
  const activeLabelId = useId();
  const banner = uploadingFileName ? <UploadInProgress fileName={uploadingFileName} /> : null;
  // Derived, not synced with effects: a finished delete closes the dialog and leaves a notice.
  const dialogResume = deletion.isSuccess ? null : deleteTarget;
  const notice = deletion.isSuccess && deletion.input ? `Deleted ${deletion.input.filename}.` : null;
  const noticeLine = notice && (
    <p role="status" className="text-sm text-fg-muted">
      {notice}
    </p>
  );

  if (query.isPending) return <ResumeOverviewSkeleton />;
  if (query.isError) {
    return (
      <ErrorState
        variant="inline"
        title="Could not load your resumes"
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const resumes = query.data;
  if (active.status !== "ready") {
    return (
      <div className="space-y-4">
        {banner}
        {noticeLine}
        <EmptyState
          icon={FileText}
          headingLevel="h3"
          title="No resume yet"
          description="Upload a PDF or TXT resume. Its extracted skills, experience and job matches then appear on this dashboard."
          action={
            <Button onClick={onUpload} disabled={Boolean(uploadingFileName)}>
              <Upload aria-hidden="true" />
              Upload a resume
            </Button>
          }
          className="py-6"
        />
      </div>
    );
  }

  const { resume } = active;
  return (
    <div className="space-y-5">
      {banner}
      {noticeLine}
      <dl className="grid grid-cols-2 gap-4">
        <div>
          <dt className="text-xs font-medium text-fg-subtle">Resumes uploaded</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums text-fg">{resumes.length}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-fg-subtle">Active resume uploaded</dt>
          <dd className="mt-1 text-sm font-medium text-fg">{formatDate(resume.created_at)}</dd>
        </div>
      </dl>

      <div role="group" aria-labelledby={activeLabelId}>
        <p id={activeLabelId} className="text-xs font-medium text-fg-subtle">
          Active resume
        </p>
        <p className="mb-3 mt-1 truncate font-medium text-fg" title={resume.filename}>
          {resume.filename}
          {!active.isNewest && <span className="ml-2 text-xs font-normal text-fg-subtle">(an older upload)</span>}
        </p>
        <ResumeProcessingStatus key={resume.id} resume={resume} showActions />
      </div>

      {resume.warnings.length > 0 && (
        <div>
          <p className="text-xs font-medium text-fg-subtle">Notes from processing</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-fg-muted">
            {resume.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="mb-2 text-sm font-semibold text-fg">All resumes</h3>
        <ResumeList
          resumes={resumes}
          activeId={resume.id}
          onSelect={(r) => onSelect(r.id)}
          onDelete={(r) => {
            deletion.reset();
            setDeleteTarget(r);
          }}
          busy={deletion.isPending}
        />
        <p className="mt-2 text-xs text-fg-subtle">The profile and matches on this page use the active resume.</p>
      </div>

      <DeleteResumeDialog
        resume={dialogResume}
        isActive={dialogResume?.id === resume.id}
        remaining={resumes.length - 1}
        onClose={() => {
          setDeleteTarget(null);
          deletion.reset();
        }}
        deletion={deletion}
      />
    </div>
  );
}
