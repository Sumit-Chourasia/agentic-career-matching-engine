import { Copy } from "lucide-react";
import { useState } from "react";

import type { OutreachDraft } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Field, Input, Textarea } from "../../components/ui/Input";

type EditableDraft = Pick<
  OutreachDraft,
  "message_type" | "subject" | "body" | "missing_information" | "removed_claims" | "source"
>;

function Notice({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="rounded-control border border-warning-200 bg-warning-50 p-3 text-sm text-warning-700">
      <p className="font-medium">{title}</p>
      <ul aria-label={title} className="mt-1 list-disc pl-5">
        {items.map((item, i) => (
          <li key={`${i}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** An editable draft. Nothing is sent or stored: the text only leaves by "Copy". */
export function DraftEditor({ draft, disabled = false }: { draft: EditableDraft; disabled?: boolean }) {
  const [subject, setSubject] = useState(draft.subject ?? "");
  const [body, setBody] = useState(draft.body);
  const [copied, setCopied] = useState<string | null>(null);
  const isEmail = draft.message_type === "email";
  const edited = body !== draft.body || subject !== (draft.subject ?? "");

  async function copy() {
    try {
      await navigator.clipboard.writeText(isEmail && subject.trim() ? `Subject: ${subject}\n\n${body}` : body);
      setCopied("Copied to the clipboard.");
    } catch {
      setCopied("Copy failed: your browser blocked clipboard access.");
    }
  }

  return (
    <section aria-label="Draft" className="space-y-4 border-t border-line pt-5">
      <div className="flex flex-wrap gap-2">
        <Badge tone="warning">Draft — not sent</Badge>
        <Badge tone={draft.source === "llm" ? "ai" : "neutral"}>
          {draft.source === "llm" ? "Written by AI" : "Built from a template (no AI)"}
        </Badge>
        {edited && <Badge>Edited by you</Badge>}
      </div>
      <Notice title="Fill in before sending" items={draft.missing_information} />
      <Notice title="Removed because your resume or the job did not support it" items={draft.removed_claims} />
      {isEmail && (
        <Field label="Subject">
          {(p) => (
            <Input
              {...p}
              value={subject}
              disabled={disabled}
              onChange={(e) => {
                setSubject(e.target.value);
                setCopied(null);
              }}
            />
          )}
        </Field>
      )}
      <Field
        label="Message"
        hint={`${body.length} characters.${edited ? " Your edits are not checked against your resume." : ""}`}
      >
        {(p) => (
          <Textarea
            {...p}
            rows={10}
            value={body}
            disabled={disabled}
            onChange={(e) => {
              setBody(e.target.value);
              setCopied(null);
            }}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => void copy()} disabled={disabled}>
          <Copy aria-hidden="true" /> Copy to clipboard
        </Button>
        {copied && (
          <p role="status" className="text-sm text-fg-muted">
            {copied}
          </p>
        )}
      </div>
    </section>
  );
}
