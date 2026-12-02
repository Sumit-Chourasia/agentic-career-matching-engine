import { Sparkles } from "lucide-react";
import { useState } from "react";

import type { MatchResult, ResumeOut } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";
import { SkeletonText } from "../../components/ui/Skeleton";
import { canScoreWithoutAi, useJobExplanation, useJobMatch } from "./jobMatchQueries";
import { MatchScore } from "./MatchScore";
import { resumeJobMessage } from "./resumeJobErrors";
import { ScoreBreakdown } from "./ScoreBreakdown";

function TextList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold text-fg">{title}</h3>
      <ul aria-label={title} className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
        {items.map((item, i) => (
          <li key={`${i}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function Evidence({ items }: { items: MatchResult["resume_evidence"] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold text-fg">Evidence from your resume</h3>
      <ul aria-label="Evidence from your resume" className="space-y-2 text-sm">
        {items.map((e, i) => (
          <li key={`${i}-${e.job_skill}`}>
            <p className="font-medium text-fg">
              {e.match === "exact" ? e.job_skill : `${e.job_skill} (related: ${e.resume_skill})`}
              <span className="font-normal text-fg-subtle">
                {" "}
                · {e.evidence_type === "explicitly_stated" ? "stated" : "inferred"}
              </span>
            </p>
            {e.quote ? (
              <blockquote className="border-l-2 border-brand-200 pl-2 italic text-fg-muted">“{e.quote}”</blockquote>
            ) : (
              <p className="text-xs text-fg-subtle">No quote in the resume.</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Score, breakdown and explanation of one job for one resume that has an extracted profile. */
export function JobMatchPanel({ resume, jobId }: { resume: ResumeOut; jobId: number }) {
  const [asked, setAsked] = useState(false);
  const match = useJobMatch(resume.id, jobId, canScoreWithoutAi(resume) || asked);
  const { explanation, generate } = useJobExplanation(resume.id, jobId);

  if (!canScoreWithoutAi(resume) && !asked && !match.data) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">
          {resume.filename} has no semantic search vector. If Gemini is set up, scoring creates one, which uses one AI
          embedding request. Otherwise the score is made without it.
        </p>
        <Button onClick={() => setAsked(true)}>Calculate match</Button>
      </div>
    );
  }
  if (match.isPending) {
    return (
      <div>
        <span className="sr-only" role="status">
          Calculating match…
        </span>
        <SkeletonText lines={5} />
      </div>
    );
  }
  if (match.isError) {
    return (
      <ErrorState
        variant="inline"
        title="Could not calculate the match"
        message={resumeJobMessage(match.error)}
        error={match.error}
        onRetry={() => void match.refetch()}
        retrying={match.isFetching}
      />
    );
  }

  // Numbers always come from the score request. The AI only ever writes text, never scores.
  const { result } = match.data;
  const text = explanation ?? match.data;
  const warnings = [...new Set([...match.data.warnings, ...(explanation?.warnings ?? [])])];
  const isAi = text.explanation_source === "llm";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <MatchScore value={result.match_score} />
        <p className="text-sm text-fg-muted">For {resume.filename}. The score is calculated by rules, not by AI.</p>
      </div>
      {warnings.length > 0 && (
        <ul
          aria-label="Match notes"
          className="space-y-1 rounded-control border border-warning-200 bg-warning-50 p-3 text-sm text-warning-700"
        >
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <ScoreBreakdown components={result.components} />

      <div className="space-y-4 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Badge tone={isAi ? "ai" : "neutral"}>{isAi ? "Explanation written by AI" : "Rule-based explanation"}</Badge>
          {!isAi && (
            <Button variant="secondary" size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>
              {!generate.isPending && <Sparkles aria-hidden="true" />}
              {generate.isPending ? "Generating…" : "Generate AI match explanation"}
            </Button>
          )}
        </div>
        {!isAi && <p className="text-xs text-fg-subtle">Uses one AI request, if Gemini is set up. It does not change the score.</p>}
        {generate.isError && (
          <ErrorState
            variant="inline"
            title="Could not generate the explanation"
            message={resumeJobMessage(generate.error)}
            error={generate.error}
          />
        )}
        <TextList title="Why it is relevant" items={text.result.why_relevant} />
        <TextList title="Possible concerns" items={text.result.concerns} />
        <TextList title="What to prepare" items={text.result.preparation_topics} />
        <Evidence items={result.resume_evidence} />
      </div>
    </div>
  );
}
