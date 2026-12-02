import { CheckCircle2, Upload } from "lucide-react";
import { useId, useState } from "react";

import { ApiError } from "../../api/errors";
import type { ResumeOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { Dialog, DialogContent } from "../../components/ui/Dialog";
import { ErrorState } from "../../components/ui/ErrorState";
import { Spinner } from "../../components/ui/Spinner";
import type { SessionMutationResult } from "../../session/useSessionMutation";
import { explainEmbedding, explainExtraction } from "./processingExplanations";
import { ResumeDropzone, SelectedFile } from "./ResumeDropzone";
import { ResumeProcessingStatus } from "./ResumeProcessingStatus";
import { validateResumeFile } from "./uploadRules";

interface ResumeUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Owned by the page, not the dialog, so closing the dialog never loses an upload in progress:
   * the request continues, and the dashboard shows it.
   */
  upload: SessionMutationResult<ResumeOut, File>;
}

/**
 * Choose -> upload -> result. The backend processes the whole resume inside the upload request,
 * so "in progress" is one honest indeterminate state: no percentage is shown, because neither
 * the server's processing nor (with fetch) the byte transfer reports progress.
 */
export function ResumeUploadDialog({ open, onOpenChange, upload }: ResumeUploadDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();

  function choose(files: File[]) {
    upload.reset(); // a new choice clears a previous failure
    const [first] = files;
    if (!first) return;
    if (files.length > 1) {
      setFile(null);
      setProblem("Please choose one file at a time.");
      return;
    }
    const issue = validateResumeFile(first);
    setFile(issue ? null : first);
    setProblem(issue);
  }

  function clearSelection() {
    setFile(null);
    setProblem(null);
  }

  function submit() {
    if (!file || upload.isPending) return; // guards against double submission
    upload.mutate(file);
  }

  function close(next: boolean) {
    onOpenChange(next);
    if (!next && !upload.isPending) {
      upload.reset();
      clearSelection();
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        title="Upload a resume"
        description="Your resume is read to build your profile and find matching jobs. Only the extracted text is kept: the original file is not stored."
        size="lg"
      >
        <div className="mt-5">
          {upload.isPending ? (
            <PendingView fileName={upload.input?.name ?? "your resume"} />
          ) : upload.isSuccess && upload.data ? (
            <ResultView
              resume={upload.data}
              onDone={() => close(false)}
              onAnother={() => {
                upload.reset();
                clearSelection();
              }}
            />
          ) : (
            <div className="space-y-4">
              {file ? (
                <SelectedFile file={file} onRemove={clearSelection} />
              ) : (
                <ResumeDropzone onFiles={choose} errorId={problem ? problemId : undefined} />
              )}
              {problem && (
                <p id={problemId} role="alert" className="text-sm font-medium text-danger-700">
                  {problem}
                </p>
              )}
              {upload.error && <UploadFailure error={upload.error} />}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button onClick={submit} disabled={!file}>
                  <Upload aria-hidden="true" />
                  {upload.isError ? "Try again" : "Upload resume"}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PendingView({ fileName }: { fileName: string }) {
  return (
    <div role="status" className="rounded-card border border-line bg-surface-muted/60 p-5">
      <p className="flex items-center gap-2 text-sm font-medium text-fg">
        <Spinner className="text-brand-600" />
        <span className="min-w-0 truncate">Uploading and analysing {fileName}…</span>
      </p>
      <p className="mt-2 text-xs text-fg-muted">
        The server reads the document, extracts your profile (an AI request when Gemini is configured) and prepares it for
        semantic search, all in one step. This can take a little while. You can close this window: the upload continues
        and the dashboard updates when it finishes.
      </p>
    </div>
  );
}

function UploadFailure({ error }: { error: Error }) {
  const timedOut = error instanceof ApiError && error.kind === "timeout";
  return (
    <div className="space-y-2">
      <ErrorState variant="inline" title="Upload failed" error={error} />
      {timedOut && (
        <p className="text-xs text-fg-muted">
          The server may still have finished processing. Check your resumes on the dashboard before uploading again.
        </p>
      )}
    </div>
  );
}

function ResultView({ resume, onDone, onAnother }: { resume: ResumeOut; onDone: () => void; onAnother: () => void }) {
  const retryable = explainExtraction(resume).retry !== null || explainEmbedding(resume).retry !== null;
  return (
    <div className="space-y-4">
      <p role="status" className="flex items-center gap-2 text-sm font-medium text-fg">
        <CheckCircle2 className="size-4.5 shrink-0 text-success-600" aria-hidden="true" />
        <span className="min-w-0 truncate">Uploaded {resume.filename}</span>
      </p>
      <ResumeProcessingStatus resume={resume} />
      {retryable && (
        <p className="text-xs text-fg-muted">
          The upload is saved. You can retry the unfinished step from the dashboard without uploading again.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onAnother}>
          Upload another
        </Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}
