import type { SearchResponse } from "../../api/types";
import { Badge } from "../../components/ui/Badge";

const MODE: Record<SearchResponse["mode"], { label: string; text: string }> = {
  semantic: { label: "Semantic search", text: "Jobs are found by meaning, then ranked." },
  lexical: { label: "Keyword search", text: "Jobs are found by matching words, then ranked." },
  filter_only: { label: "Filters only", text: "No search text or resume vector was used: the newest jobs that pass your filters are ranked." },
};

/** Says honestly how the results were found, and every limit or fallback the backend reported. */
export function SearchSummary({ data, personal }: { data: SearchResponse; personal: boolean }) {
  const mode = MODE[data.mode];
  const notes = [
    ...data.warnings,
    ...(data.candidate_pool_capped
      ? [`Only the first ${data.total} candidate jobs were ranked and sorted. Add filters to reach other jobs.`]
      : []),
    ...(personal && data.skill_basis !== "profile"
      ? ["Your resume has no skills to compare, so skills were not matched against it."]
      : []),
  ];
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        <Badge tone="brand">{mode.label}</Badge>
        <span>{mode.text}</span>
      </p>
      {notes.length > 0 && (
        <ul
          aria-label="Search notes"
          className="space-y-1 rounded-control border border-warning-200 bg-warning-50 p-3 text-sm text-warning-700"
        >
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
