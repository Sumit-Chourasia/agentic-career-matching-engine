import { Trash2 } from "lucide-react";

import { ApiError } from "../../api/errors";
import type { ConversationOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { Dialog, DialogContent } from "../../components/ui/Dialog";
import { ErrorState } from "../../components/ui/ErrorState";
import type { SessionMutationResult } from "../../session/useSessionMutation";
import { conversationTitle } from "./ConversationList";

/** While the request runs, the dialog cannot be closed and the button cannot be pressed again. */
export function DeleteConversationDialog({
  conversation,
  onClose,
  deletion,
}: {
  /** null keeps the dialog closed. */
  conversation: ConversationOut | null;
  onClose: () => void;
  deletion: SessionMutationResult<void, ConversationOut>;
}) {
  const pending = deletion.isPending;
  const gone = deletion.error instanceof ApiError && deletion.error.status === 404;
  return (
    <Dialog open={conversation !== null} onOpenChange={(open) => !open && !pending && onClose()}>
      {conversation && (
        <DialogContent
          title="Delete this conversation?"
          description={`“${conversationTitle(conversation)}” and all its messages and drafts will be permanently deleted. Your resumes are not affected.`}
        >
          {deletion.error && (
            <ErrorState
              variant="inline"
              className="mt-4"
              title={gone ? "This conversation no longer exists" : "Could not delete the conversation"}
              message={gone ? "It was already deleted. The list has been refreshed." : undefined}
              error={deletion.error}
            />
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={pending}>
              {gone ? "Close dialog" : "Cancel"}
            </Button>
            {!gone && (
              <Button variant="danger" loading={pending} onClick={() => !pending && deletion.mutate(conversation)}>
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
