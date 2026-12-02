import { ApiError } from "../../api/errors";
import type { AgentReply } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";

/** A request that failed. The typed text is still in the message box. */
export function SendFailure({ error, onRefresh }: { error: Error; onRefresh: () => void }) {
  const api = error instanceof ApiError ? error : null;
  let title = "Your message could not be sent";
  let message: string | undefined;
  if (api?.status === 409) {
    title = "A reply is already being written";
    message = "Wait a moment, refresh the conversation, then send your message again. Your text is still here.";
  } else if (api?.status === 503) {
    title = "The assistant is not available";
    message = `${api.message} Your text is still here.`;
  } else if (api?.status === 404) {
    message = "The conversation or the resume no longer exists. Your text is still here.";
  } else if (api?.kind === "timeout" || api?.kind === "network") {
    title = "No answer from the server";
    message = "Your message may still have arrived. Check the conversation before you send it again.";
  }
  return (
    <div className="space-y-2">
      <ErrorState variant="inline" title={title} message={message} error={error} />
      <Button variant="secondary" size="sm" onClick={onRefresh}>
        Refresh conversation
      </Button>
    </div>
  );
}

/** A turn that ended without a normal answer. */
export function ReplyNotice({ reply }: { reply: AgentReply }) {
  if (reply.stopped_reason === "final_answer") return null;
  const text =
    reply.stopped_reason === "iteration_limit"
      ? "The assistant reached its step limit, so this answer may be incomplete."
      : reply.model_error?.transient === false
        ? "The AI service rejected this request. Your text is back in the message box; sending it again may not help."
        : "The AI service failed before it finished. Your text is back in the message box, so you can send it again.";
  return (
    <p role="alert" className="rounded-control border border-warning-200 bg-warning-50 p-3 text-sm text-warning-700">
      {text}
    </p>
  );
}
