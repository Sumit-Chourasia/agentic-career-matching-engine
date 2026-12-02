import { Badge, type BadgeTone } from "./Badge";
import { cx } from "./cx";

interface TagListProps {
  items: readonly string[];
  /** Accessible name for the list, e.g. "Matching skills". */
  label: string;
  tone?: BadgeTone;
  /** Show at most this many; the rest are summarised as "+N more". */
  max?: number;
  className?: string;
}

/** A labelled list of short tags (skills, technologies). Renders nothing for an empty list. */
export function TagList({ items, label, tone = "neutral", max = Number.POSITIVE_INFINITY, className }: TagListProps) {
  if (items.length === 0) return null;
  const shown = items.slice(0, max);
  const hidden = items.length - shown.length;
  return (
    <ul aria-label={label} className={cx("flex flex-wrap gap-1.5", className)}>
      {shown.map((item) => (
        <li key={item}>
          <Badge tone={tone}>{item}</Badge>
        </li>
      ))}
      {hidden > 0 && (
        <li>
          <Badge tone="neutral">+{hidden} more</Badge>
        </li>
      )}
    </ul>
  );
}
