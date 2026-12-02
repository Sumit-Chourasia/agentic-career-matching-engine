import { Info, MessagesSquare } from "lucide-react";
import { useState } from "react";

import type { ConversationOut } from "../api/types";
import { PageHeader, PageStack } from "../components/layout/Page";
import { SectionCard } from "../components/layout/SectionCard";
import { Button } from "../components/ui/Button";
import { Dialog, DialogContent, DialogTrigger } from "../components/ui/Dialog";
import { useAssistant } from "../features/assistant/assistantState";
import { ChatPanel } from "../features/assistant/ChatPanel";
import { ConversationList } from "../features/assistant/ConversationList";
import { DeleteConversationDialog } from "../features/assistant/DeleteConversationDialog";
import { useHealth } from "../features/health/useHealth";

/** Conversations on the left (a drawer on small screens), the open chat on the right. */
export function AssistantPage() {
  const { openId, open, send, deletion } = useAssistant();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [target, setTarget] = useState<ConversationOut | null>(null);
  const llmOff = useHealth().data?.llm_configured === false;

  const list = (
    <ConversationList
      openId={openId}
      busyId={send.isPending ? (send.input?.conversationId ?? null) : null}
      onOpen={(id) => {
        open(id);
        setDrawerOpen(false);
      }}
      onDelete={(c) => {
        deletion.reset();
        setDrawerOpen(false);
        setTarget(c);
      }}
    />
  );

  return (
    <PageStack>
      <PageHeader
        eyebrow="Assistant"
        title="Career assistant"
        description="Search jobs, check missing skills and draft messages by chatting."
        actions={
          <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DialogTrigger asChild>
              <Button variant="secondary" className="lg:hidden">
                <MessagesSquare aria-hidden="true" /> Conversations
              </Button>
            </DialogTrigger>
            <DialogContent title="Conversations" side="left">
              <div className="mt-5">{list}</div>
            </DialogContent>
          </Dialog>
        }
      />

      {llmOff && (
        <p
          role="note"
          className="flex gap-2 rounded-control border border-warning-200 bg-warning-50 p-4 text-sm text-warning-700"
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          The assistant needs an AI key (Gemini) on the server, and none is set up. You can still read and delete your
          conversations.
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside aria-label="Conversation list" className="hidden lg:block">
          {list}
        </aside>
        <SectionCard title={openId === null ? "New conversation" : "Conversation"}>
          <ChatPanel key={openId ?? "new"} />
        </SectionCard>
      </div>

      <DeleteConversationDialog
        conversation={deletion.isSuccess ? null : target}
        onClose={() => {
          setTarget(null);
          deletion.reset();
        }}
        deletion={deletion}
      />
      {deletion.isSuccess && (
        <p role="status" className="sr-only">
          Conversation deleted.
        </p>
      )}
    </PageStack>
  );
}
