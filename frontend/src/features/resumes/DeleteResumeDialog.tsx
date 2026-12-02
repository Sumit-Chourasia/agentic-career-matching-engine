import { Trash2 } from "lucide-react";

import { ApiError } from "../../api/errors";
import type { ResumeOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { Dialog, DialogContent } from "../../components/ui/Dialog";
import { ErrorState } from "../../components/ui/ErrorState";
import type { SessionMutationResult } from "../../session/useSessionMutation";

interface DeleteResumeDialogProps {
  /** The resume to delete; null keeps the dialog closed. */
  resume: ResumeOut | null;
  isActive: boolean;
  remaining: number;
  onClose: () => void;
  deletion: SessionMutationResult<void, ResumeOut>;
}

/**
 * Confirmation for a permanent delete. The text states exactly what the backend removes
 * (services/resume_service.py delete_resume: FK CASCADE, conversations SET NULL). While the
 * request runs, the dialog cannot be dismissed and the button cannot be pressed again.
 */
export function DeleteResumeDialog({ resume, isActive, remaining, onClose, deletion }: DeleteResumeDialogProps) {
  const pending = deletion.isPending;
  const alreadyGone = deletion.error instanceof ApiError && deletion.error.status === 404;
  return (
    <Dialog
      open={resume !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      {resume && (
        <DialogContent title="Delete this resume?" description={`“${resume.filename}” will be permanently deleted, together with:`}>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-fg">
            <li>the stored resume text</li>
            <li>the extracted profile</li>
            <li>the semantic search embedding</li>
            <li>all saved job matches for this resume</li>
          </ul>
          <p className="mt-3 text-sm text-fg-muted">
            Career assistant conversations are kept, but will no longer be linked to this resume. This cannot be undone.
          </p>
          {isActive && (
            <p className="mt-2 text-sm text-fg-muted">
              {remaining > 0
                ? "It is the active resume: the dashboard and profile will switch to your newest remaining resume."
                : "It is your only resume: the dashboard and profile will be empty until you upload another."}
            </p>
          )}
          {deletion.error && (
            <ErrorState
              variant="inline"
              className="mt-4"
              title={alreadyGone ? "This resume no longer exists" : "Could not delete the resume"}
              message={alreadyGone ? "It was already deleted. The list has been refreshed." : undefined}
              error={deletion.error}
            />
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            {!alreadyGone && (
              <Button variant="danger" onClick={() => !pending && deletion.mutate(resume)} loading={pending}>
                {!pending && <Trash2 aria-hidden="true" />}
                {pending ? "Deleting…" : "Delete permanently"}
              </Button>
            )}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
