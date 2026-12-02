import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

import type { ProfileResponse, ResumeOut } from "../../api/types";
import { formatDate } from "../../lib/format";
import { yearsOfExperience } from "./profileDetails";
import { SENIORITY_LABEL } from "./profileView";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-fg-subtle">{label}</dt>
      <dd className="mt-1 text-sm text-fg">{children}</dd>
    </div>
  );
}

const NotDetermined = () => <span className="text-fg-muted">Not determined from the resume</span>;

function extractionSource({ extraction_method, model }: ProfileResponse): string {
  if (extraction_method === "llm") return model ? `AI extraction (${model})` : "AI extraction";
  if (extraction_method === "rule_based") return "Rule-based parsing (no AI configured on the server)";
  return "Not recorded";
}

/**
 * The profile header: career summary, seniority and experience, where the data came from, and
 * every extraction warning. Unknown values say so ("Not determined"); 0 is only shown when the
 * extraction actually produced 0.
 */
export function SummarySection({ data, resume }: { data: ProfileResponse; resume: ResumeOut }) {
  const { profile } = data;
  const years = yearsOfExperience(profile);
  const summary = profile.career_summary?.trim();
  return (
    <div className="space-y-5">
      {summary ? (
        <p className="max-w-prose whitespace-pre-line text-base text-fg">{summary}</p>
      ) : (
        <p className="text-sm text-fg-muted">The resume has no career summary.</p>
      )}

      <dl className="grid gap-4 sm:grid-cols-3">
        <Fact label="Seniority">{profile.seniority_level ? SENIORITY_LABEL[profile.seniority_level] : <NotDetermined />}</Fact>
        <Fact label="Experience">
          {years ? (
            <>
              <span className="font-medium tabular-nums">{years.text}</span>
              {years.basis && <span className="block text-xs text-fg-muted">{years.basis}</span>}
              {years.evidence && (
                <span className="mt-0.5 block text-xs italic text-fg-subtle">“{years.evidence}”</span>
              )}
            </>
          ) : (
            <NotDetermined />
          )}
        </Fact>
        <Fact label="Extracted with">
          {extractionSource(data)}
          <span className="block text-xs text-fg-muted">
            From {resume.filename}, uploaded {formatDate(resume.created_at)}
          </span>
        </Fact>
      </dl>

      {data.warnings.length > 0 && (
        <div className="rounded-control border border-warning-200 bg-warning-50 p-3 text-warning-700">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <AlertTriangle className="size-4" aria-hidden="true" /> Extraction notes
          </p>
          <ul aria-label="Extraction notes" className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs">
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
