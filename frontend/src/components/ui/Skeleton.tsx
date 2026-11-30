import { cx } from "./cx";

/**
 * Placeholder shape while content loads. Hidden from assistive tech: the loading REGION must
 * announce itself (e.g. aria-busy="true" plus a visually hidden "Loading …" in role="status").
 */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx("animate-pulse rounded-control bg-ink-200/70", className)} />;
}

/** A paragraph-like block of skeleton lines; the last line is shorter. */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cx("space-y-2", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx("h-3.5", i === lines - 1 && lines > 1 ? "w-3/5" : "w-full")} />
      ))}
    </div>
  );
}
