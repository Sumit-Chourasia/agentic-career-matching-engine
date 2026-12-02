import { Send } from "lucide-react";
import { type FormEvent, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/Button";
import { Field, Textarea } from "../../components/ui/Input";
import { MAX_MESSAGE_CHARS, messageLength } from "./history";

const STARTERS = [
  "Find remote Python backend roles matching my resume",
  "What skills am I missing for my top match?",
  "Draft a LinkedIn outreach message for the best match",
];

/** Picking one only fills the text box: nothing is sent until the user sends it. */
export function StarterPrompts({ onPick, disabled }: { onPick: (text: string) => void; disabled: boolean }) {
  return (
    <ul aria-label="Example questions" className="flex flex-wrap gap-2">
      {STARTERS.map((s) => (
        <li key={s}>
          <Button variant="secondary" size="sm" className="h-auto min-h-8 whitespace-normal py-1.5 text-left" disabled={disabled} onClick={() => onPick(s)}>
            {s}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function Composer({
  text,
  onChange,
  onSend,
  sending,
  blocked,
}: {
  text: string;
  onChange: (text: string) => void;
  onSend: (message: string) => void;
  /** A reply is being written in this conversation. */
  sending: boolean;
  /** Why nothing can be sent right now, or null. */
  blocked: string | null;
}) {
  const length = messageLength(text);
  const tooLong = length > MAX_MESSAGE_CHARS;
  const canSend = !sending && blocked === null && length > 0 && !tooLong;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (canSend) onSend(text.trim());
  }

  function onKeyDown(event: KeyboardEvent) {
    // Not while an input method (e.g. for Japanese) is composing: Enter then picks a word.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <form aria-label="Send a message" onSubmit={submit} className="space-y-3">
      <Field
        label="Your message"
        hint={`${length} / ${MAX_MESSAGE_CHARS} characters. Enter sends, Shift+Enter starts a new line. Each message uses several AI requests.`}
        error={tooLong ? `Your message is ${length - MAX_MESSAGE_CHARS} characters too long.` : undefined}
      >
        {(p) => (
          <Textarea
            {...p}
            className="min-h-24"
            rows={3}
            value={text}
            readOnly={sending}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!canSend} loading={sending}>
          {!sending && <Send aria-hidden="true" />}
          {sending ? "Waiting for the reply…" : "Send"}
        </Button>
        {blocked && <p className="text-sm text-fg-muted">{blocked}</p>}
      </div>
    </form>
  );
}
