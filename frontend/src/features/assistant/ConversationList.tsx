import { Plus, Trash2 } from "lucide-react";

import type { ConversationOut } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { cx } from "../../components/ui/cx";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { useConversations } from "./assistantQueries";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export const conversationTitle = (c: Pick<ConversationOut, "title">) => c.title?.trim() || "Untitled conversation";

/** The session's conversations, newest activity first. Used in the side panel and the mobile drawer. */
export function ConversationList({
  openId,
  busyId,
  onOpen,
  onDelete,
}: {
  openId: string | null;
  /** A conversation with a reply being written cannot be deleted. */
  busyId: string | null;
  onOpen: (id: string | null) => void;
  onDelete: (c: ConversationOut) => void;
}) {
  const query = useConversations();
  return (
    <div className="space-y-3">
      <Button variant="secondary" className="w-full" onClick={() => onOpen(null)}>
        <Plus aria-hidden="true" /> New conversation
      </Button>
      {query.isPending ? (
        <div>
          <span className="sr-only" role="status">
            Loading conversations…
          </span>
          <SkeletonText lines={4} />
        </div>
      ) : query.isError && !query.data ? (
        <ErrorState
          variant="inline"
          title="Could not load your conversations"
          error={query.error}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : query.data.length === 0 ? (
        <p className="text-sm text-fg-muted">No conversations yet.</p>
      ) : (
        <ul aria-label="Conversations" className="space-y-1">
          {query.data.map((c) => {
            const title = conversationTitle(c);
            const isOpen = c.id === openId;
            return (
              <li key={c.id} className={cx("flex items-center gap-1 rounded-control", isOpen && "bg-brand-50")}>
                <button
                  type="button"
                  aria-current={isOpen ? "true" : undefined}
                  onClick={() => onOpen(c.id)}
                  className="min-w-0 flex-1 rounded-control px-3 py-2 text-left hover:bg-ink-100"
                >
                  <span className="block truncate text-sm font-medium text-fg">{title}</span>
                  <span className="block text-xs text-fg-subtle">{when.format(new Date(c.updated_at))}</span>
                </button>
                <Button
                  variant="danger-ghost"
                  size="icon-sm"
                  aria-label={`Delete ${title}`}
                  disabled={c.id === busyId}
                  onClick={() => onDelete(c)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
