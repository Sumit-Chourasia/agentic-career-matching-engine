import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import type { JobOut } from "../../api/types";
import { TagList } from "../../components/ui/TagList";
import { experienceText, labelOf, safeWebUrl, salaryText } from "./jobFormat";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-fg-subtle">{label}</dt>
      <dd className="mt-0.5 text-sm text-fg">{children}</dd>
    </div>
  );
}

function Skills({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-fg">{title}</h3>
      {items.length > 0 ? <TagList items={items} label={title} /> : <p className="text-sm text-fg-muted">None listed.</p>}
    </div>
  );
}

/** Everything the listing says. A missing value says "Not stated". */
export function JobFacts({ job }: { job: JobOut }) {
  const url = job.is_synthetic ? null : safeWebUrl(job.source_url);
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Fact label="Salary">{salaryText(job)}</Fact>
        <Fact label="Experience">{experienceText(job)}</Fact>
        <Fact label="Seniority">{labelOf(job.seniority) ?? "Not stated"}</Fact>
        <Fact label="Employment">{labelOf(job.employment_type) ?? "Not stated"}</Fact>
        <Fact label="Industry">{job.industry ?? "Not stated"}</Fact>
        <Fact label="Company size">{job.company_size ?? "Not stated"}</Fact>
        <Fact label="Date posted">{job.date_posted ?? "Not stated"}</Fact>
      </dl>
      <Skills title="Required skills" items={job.required_skills} />
      <Skills title="Preferred skills" items={job.preferred_skills} />
      <div>
        <h3 className="mb-2 text-sm font-semibold text-fg">Description</h3>
        <p className="max-w-prose whitespace-pre-line text-sm text-fg-muted">{job.description}</p>
      </div>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"
        >
          Original listing <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      )}
    </div>
  );
}
