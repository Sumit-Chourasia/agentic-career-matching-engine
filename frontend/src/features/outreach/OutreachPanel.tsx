import { PenLine } from "lucide-react";
import { type FormEvent, useState } from "react";

import type { OutreachDraft, OutreachRequest } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";
import { Field, Input, Select } from "../../components/ui/Input";
import { useOutreachDraft } from "../matches/jobMatchQueries";
import { resumeJobMessage } from "../matches/resumeJobErrors";
import { DraftEditor } from "./DraftEditor";

const TONES: OutreachRequest["tone"][] = ["professional", "friendly", "concise"];

/** Form plus editor. Nothing is ever sent or stored: the text only leaves by "Copy". */
export function OutreachPanel({ resumeId, jobId }: { resumeId: string; jobId: number }) {
  const [messageType, setMessageType] = useState<OutreachRequest["message_type"]>("linkedin");
  const [tone, setTone] = useState<OutreachRequest["tone"]>("professional");
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  // Kept here, not read from the mutation: a failed second try must not lose the edited draft.
  const [current, setCurrent] = useState<{ version: number; draft: OutreachDraft } | null>(null);
  const generate = useOutreachDraft(resumeId, jobId, (draft) =>
    setCurrent((c) => ({ version: (c?.version ?? 0) + 1, draft })),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (generate.isPending) return;
    generate.mutate({
      message_type: messageType,
      tone,
      recipient_name: name.trim() || null,
      recipient_role: role.trim() || null,
    });
  }

  return (
    <div className="space-y-6">
      <form aria-label="Outreach draft" onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Message type">
            {(p) => (
              <Select {...p} value={messageType} onChange={(e) => setMessageType(e.target.value === "email" ? "email" : "linkedin")}>
                <option value="linkedin">LinkedIn message</option>
                <option value="email">Email</option>
              </Select>
            )}
          </Field>
          <Field label="Tone">
            {(p) => (
              <Select {...p} value={tone} onChange={(e) => setTone(TONES.find((t) => t === e.target.value) ?? "professional")}>
                <option value="professional">Professional</option>
                <option value="friendly">Friendly</option>
                <option value="concise">Concise</option>
              </Select>
            )}
          </Field>
          <Field label="Recipient name (optional)">
            {(p) => <Input {...p} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Recipient role (optional)">
            {(p) => <Input {...p} maxLength={100} value={role} onChange={(e) => setRole(e.target.value)} />}
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={generate.isPending}>
            {!generate.isPending && <PenLine aria-hidden="true" />}
            {generate.isPending ? "Writing draft…" : current ? "Generate a new draft" : "Generate draft"}
          </Button>
          <p className="text-xs text-fg-subtle">
            Uses one or two AI requests, if Gemini is set up.
            {current && " A new draft replaces the text below, including your edits."}
          </p>
        </div>
      </form>
      {generate.error && (
        <ErrorState
          variant="inline"
          title="Could not write a draft"
          message={resumeJobMessage(generate.error)}
          error={generate.error}
        />
      )}
      {current && <DraftEditor key={current.version} draft={current.draft} disabled={generate.isPending} />}
    </div>
  );
}
