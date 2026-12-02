import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useApi } from "../../api/ApiProvider";
import { ApiError } from "../../api/errors";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { Spinner } from "../../components/ui/Spinner";
import { useSession } from "../../session/SessionProvider";
import { useHealth } from "../health/useHealth";
import { useActiveResume } from "../resumes/activeResume";
import { ActiveResumePicker } from "../resumes/ActiveResumePicker";
import { refreshConversation, useConversation, useLoadOlder } from "./assistantQueries";
import { useAssistant } from "./assistantState";
import { Composer, StarterPrompts } from "./Composer";
import { hasOlder, toTurns } from "./history";
import { ReplyNotice, SendFailure } from "./SendNotice";
import { TurnView, UserBubble } from "./TurnView";

/** The open conversation (or the "new conversation" screen) with its message box. */
export function ChatPanel() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { sessionId, isCurrentSession } = useSession();
  const { openId, open, draft, setDraft, resumeChoice, chooseResume, send, submit } = useAssistant();
  const conversation = useConversation(openId);
  const older = useLoadOlder(openId ?? "");
  const llmOff = useHealth().data?.llm_configured === false;
  const { resumes, active } = useActiveResume();
  const logRef = useRef<HTMLDivElement>(null);

  const data = openId === null ? undefined : conversation.data;
  const messages = data?.messages ?? [];
  const turns = toTurns(messages);

  // Which conversation the last send belongs to, so its state is shown only there.
  const sentHere = send.input !== undefined && (send.input.conversationId === openId || send.data?.conversation_id === openId);
  const sending = send.isPending && sentHere;
  // The server saves the message first, so a reload while waiting may already contain it.
  const pendingText = sending ? (send.input?.message ?? "") : "";
  const alreadySaved = messages.some(
    (m) => m.role === "user" && m.seq > (send.input?.afterSeq ?? 0) && m.content === pendingText,
  );
  const sendingElsewhere = send.isPending && !sentHere;

  // Resume for the next message: the user's pick, else the conversation's own, else (for a new
  // conversation) the active resume. A resume the list does not contain is never sent.
  const list = resumes.data ?? [];
  const fallback = openId !== null ? (data?.resume_id ?? null) : active.status === "ready" ? active.resume.id : null;
  const wanted = resumeChoice === undefined ? fallback : resumeChoice;
  const resumeId = list.some((r) => r.id === wanted) ? wanted : null;
  const canHaveNoResume = !data?.resume_id || resumeId === null; // the backend cannot unlink a resume again

  // Keep the newest message in view, but do not jump when older ones are loaded.
  const lastSeq = messages.at(-1)?.seq ?? 0;
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [openId, lastSeq, sending]);

  if (openId !== null && conversation.isError && !data) {
    const gone = conversation.error instanceof ApiError && conversation.error.status === 404;
    return (
      <div className="space-y-3">
        <ErrorState
          title={gone ? "This conversation no longer exists" : "Could not load this conversation"}
          error={conversation.error}
          onRetry={() => void conversation.refetch()}
          retrying={conversation.isFetching}
        />
        <Button variant="secondary" onClick={() => open(null)}>
          Start a new conversation
        </Button>
      </div>
    );
  }
  const loading = openId !== null && !data;

  return (
    <div className="space-y-5">
      {list.length > 0 && !loading && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <p className="text-sm text-fg-muted">
            {resumeId ? "The assistant uses this resume. A change counts from your next message." : "The assistant is not using a resume."}
          </p>
          <ActiveResumePicker
            resumes={list}
            activeId={resumeId ?? ""}
            onSelect={chooseResume}
            noResume={
              canHaveNoResume
                ? { label: "No resume", selected: resumeId === null, onSelect: () => chooseResume(null) }
                : undefined
            }
          />
        </div>
      )}

      {loading ? (
        <div>
          <span className="sr-only" role="status">
            Loading messages…
          </span>
          <SkeletonText lines={6} />
        </div>
      ) : (
        <div
          ref={logRef}
          role="region"
          aria-label="Messages"
          tabIndex={0}
          className="max-h-[60dvh] space-y-5 overflow-y-auto rounded-card border border-line p-4"
        >
          {hasOlder(messages) && (
            <div className="space-y-2 text-center">
              <Button
                variant="secondary"
                size="sm"
                loading={older.isPending}
                onClick={() => messages[0] && older.mutate(messages[0].seq)}
              >
                Load older messages
              </Button>
              {older.error && <ErrorState variant="inline" title="Could not load older messages" error={older.error} />}
            </div>
          )}
          {turns.length > 0 && (
            <ol aria-label="Conversation" className="space-y-6">
              {turns.map((t) => (
                <TurnView key={t.turn} turn={t} />
              ))}
            </ol>
          )}
          {turns.length === 0 && !sending && (
            <div className="space-y-3">
              <p className="text-sm text-fg-muted">
                Ask about jobs, missing skills or a message to a recruiter. The assistant can make mistakes, so check its answers.
              </p>
              <StarterPrompts onPick={setDraft} disabled={llmOff} />
            </div>
          )}
          {sending && (
            <>
              {!alreadySaved && <UserBubble text={pendingText} />}
              <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
                <Spinner /> The assistant is working…
              </p>
            </>
          )}
        </div>
      )}

      {conversation.isError && data && (
        <ErrorState
          variant="inline"
          title="Could not refresh this conversation"
          error={conversation.error}
          onRetry={() => void conversation.refetch()}
          retrying={conversation.isFetching}
        />
      )}
      {sentHere && send.error && (
        <SendFailure
          error={send.error}
          onRefresh={() => void refreshConversation({ api, queryClient, isCurrentSession }, sessionId, openId)}
        />
      )}
      {sentHere && send.isSuccess && send.data && <ReplyNotice reply={send.data} />}

      <Composer
        text={draft}
        onChange={setDraft}
        onSend={(message) => submit(message, resumeId, lastSeq)}
        sending={sending}
        blocked={
          llmOff
            ? "Sending is off: the server has no AI key."
            : sendingElsewhere
              ? "A reply is being written in another conversation."
              : loading
                ? "Loading the conversation…"
                : null
        }
      />
    </div>
  );
}
