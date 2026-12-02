import { CheckCircle2, XCircle } from "lucide-react";
import { Link } from "react-router";

import { Badge } from "../../components/ui/Badge";
import { DraftEditor } from "../outreach/DraftEditor";
import type { JobLink, ToolRecord, Turn } from "./history";

const TOOL_LABEL: Record<string, string> = {
  search_jobs: "Searched jobs",
  get_skill_gap: "Checked skill gap",
  draft_outreach: "Drafted a message",
};

export function UserBubble({ text }: { text: string }) {
  return (
    <div className="ml-auto max-w-[85%] rounded-card bg-brand-600 px-4 py-2.5 text-sm text-white">
      <span className="sr-only">You: </span>
      <p className="whitespace-pre-line break-words">{text}</p>
    </div>
  );
}

function AssistantBubble({ text }: { text: string }) {
  return (
    <div className="max-w-[85%] rounded-card border border-line bg-surface-muted px-4 py-2.5 text-sm text-fg">
      <span className="sr-only">Assistant: </span>
      {/* Plain text on purpose: AI output is never turned into HTML. */}
      <p className="whitespace-pre-line break-words">{text}</p>
    </div>
  );
}

function ToolList({ records }: { records: ToolRecord[] }) {
  return (
    <ul aria-label="Tools used" className="space-y-1.5">
      {records.map((r, i) => (
        <li key={`${i}-${r.call_id ?? r.name}`} className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Badge tone={r.ok ? "success" : "danger"}>
            {r.ok ? <CheckCircle2 aria-hidden="true" /> : <XCircle aria-hidden="true" />}
            {TOOL_LABEL[r.name] ?? r.name}: {r.ok ? "ok" : "error"}
          </Badge>
          <code className="font-mono text-fg-subtle">{r.name}</code>
          <span className="min-w-0 break-words">{r.ok ? r.summary : (r.error ?? r.summary)}</span>
        </li>
      ))}
    </ul>
  );
}

function JobLinks({ jobs }: { jobs: JobLink[] }) {
  if (jobs.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-fg-subtle">Jobs in this answer</p>
      <ul aria-label="Jobs in this answer" className="space-y-1 text-sm">
        {jobs.map((j) => (
          <li key={j.jobId}>
            <Link to={`/jobs/${j.jobId}`} className="font-medium text-brand-700 hover:underline">
              {j.title}
            </Link>
            <span className="text-fg-muted">
              {" "}
              · {j.company}
              {j.score !== null && ` · match ${Math.round(j.score)}/100`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One question with everything the assistant did to answer it, in the order it happened. */
export function TurnView({ turn }: { turn: Turn }) {
  return (
    <li className="space-y-3">
      {turn.items.map((item) => {
        switch (item.kind) {
          case "user":
            return <UserBubble key={item.id} text={item.text} />;
          case "assistant":
            return <AssistantBubble key={item.id} text={item.text} />;
          case "tools":
            return <ToolList key={item.id} records={item.records} />;
          case "draft":
            return (
              <div key={item.id} className="rounded-card border border-line bg-surface p-4">
                <p className="mb-3 text-sm font-semibold text-fg">
                  {item.draft.message_type === "email" ? "Email" : "LinkedIn message"} for {item.draft.job_title} at{" "}
                  {item.draft.company}
                </p>
                <DraftEditor draft={item.draft} />
              </div>
            );
        }
      })}
      <JobLinks jobs={turn.jobs} />
    </li>
  );
}
