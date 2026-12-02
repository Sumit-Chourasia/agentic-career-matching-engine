import type { ReactNode } from "react";

import type { ExistingSkill, GapItem } from "../../api/types";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { useSkillGap } from "../matches/jobMatchQueries";
import { resumeJobMessage } from "../matches/resumeJobErrors";

const PRIORITY: Record<GapItem["priority"], { label: string; tone: BadgeTone }> = {
  high: { label: "High priority", tone: "danger" },
  medium: { label: "Medium priority", tone: "warning" },
  low: { label: "Low priority", tone: "neutral" },
};

const STRENGTH: Record<ExistingSkill["strength"], string> = {
  professional: "used in paid work",
  non_professional: "not from paid work",
  inferred: "only implied by your resume",
};

const KIND = { prerequisite: "Learn first", learn: "Learn", strengthen: "Build on what you know" } as const;

function Group({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-fg">{title}</h3>
      {children.length === 0 ? (
        <p className="text-sm text-fg-muted">{empty}</p>
      ) : (
        <ul aria-label={title} className="space-y-2">
          {children}
        </ul>
      )}
    </div>
  );
}

const coverage = (pct: number | null) => (pct === null ? "The job lists none" : `${pct}%`);

const existing = (s: ExistingSkill) => (
  <li key={s.skill} className="text-sm">
    <span className="font-medium text-fg">{s.skill}</span> <span className="text-fg-muted">· {STRENGTH[s.strength]}</span>
  </li>
);

const gap = (g: GapItem) => (
  <li key={g.skill} className="text-sm">
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-medium text-fg">{g.skill}</span>
      <Badge tone={PRIORITY[g.priority].tone}>{PRIORITY[g.priority].label}</Badge>
      {g.status === "partial" && <span className="text-xs text-fg-subtle">{g.required ? "required" : "optional"}</span>}
    </span>
    <span className="text-fg-muted">{g.reason}</span>
  </li>
);

/** What the resume covers, what it lacks, and in which order to learn it. Rule-based, no AI. */
export function SkillGapPanel({ resumeId, jobId }: { resumeId: string; jobId: number }) {
  const query = useSkillGap(resumeId, jobId);
  if (query.isPending) return <SkeletonText lines={5} />;
  if (query.isError) {
    return (
      <ErrorState
        variant="inline"
        title="Could not load the skill gap"
        message={resumeJobMessage(query.error)}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  const r = query.data;
  // The backend lists partly covered skills under "missing" too: show each skill only once.
  const missing = (items: GapItem[]) => items.filter((g) => g.status === "missing").map(gap);
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-4">
        <div>
          <dt className="text-xs text-fg-subtle">Required skills covered</dt>
          <dd className="text-lg font-semibold text-fg">{coverage(r.required_coverage_pct)}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-subtle">Preferred skills covered</dt>
          <dd className="text-lg font-semibold text-fg">{coverage(r.preferred_coverage_pct)}</dd>
        </div>
      </dl>
      <div className="grid gap-6 sm:grid-cols-2">
        <Group title="Required skills you have" empty="None.">{r.existing_required.map(existing)}</Group>
        <Group title="Preferred skills you have" empty="None.">{r.existing_preferred.map(existing)}</Group>
        <Group title="Missing required skills" empty="None.">{missing(r.missing_required)}</Group>
        <Group title="Missing optional skills" empty="None.">{missing(r.missing_preferred)}</Group>
      </div>
      <Group title="Partly covered skills" empty="None.">{r.partial_matches.map(gap)}</Group>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-fg">Learning order</h3>
        {r.learning_sequence.length === 0 ? (
          <p className="text-sm text-fg-muted">Nothing to learn: every listed skill is on your resume, or the job lists none.</p>
        ) : (
          <ol aria-label="Learning order" className="space-y-3">
            {r.learning_sequence.map((step) => (
              <li key={step.order} className="text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-fg">
                    {step.order}. {step.skill}
                  </span>
                  <Badge tone="brand">{KIND[step.kind]}</Badge>
                  <Badge tone={PRIORITY[step.priority].tone}>{PRIORITY[step.priority].label}</Badge>
                </span>
                <span className="text-fg-muted">
                  {step.reason}
                  {step.unlocks.length > 0 && ` Unlocks: ${step.unlocks.join(", ")}.`}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      {r.notes.length > 0 && (
        <ul aria-label="Skill gap notes" className="list-disc space-y-1 pl-5 text-xs text-fg-muted">
          {r.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
