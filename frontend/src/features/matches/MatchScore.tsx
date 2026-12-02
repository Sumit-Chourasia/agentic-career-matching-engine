/** The backend's 0-100 match score, rounded and never recomputed. */
export function MatchScore({ value }: { value: number }) {
  const score = Math.round(value);
  return (
    <div className="flex shrink-0 items-baseline gap-1 sm:w-20 sm:flex-col sm:items-start sm:gap-0">
      <p className="text-2xl font-semibold tabular-nums text-brand-700">
        <span className="sr-only">Match score </span>
        {score}
        <span className="text-sm font-medium text-fg-subtle">/100</span>
      </p>
      <div className="hidden h-1.5 w-full overflow-hidden rounded-full bg-ink-100 sm:mt-1.5 sm:block" aria-hidden="true">
        <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, Math.max(0, score))}%` }} />
      </div>
    </div>
  );
}
