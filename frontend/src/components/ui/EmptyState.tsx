import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cx } from "./cx";

interface EmptyStateProps {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  /** The next useful step, e.g. an "Upload resume" button. */
  action?: ReactNode;
  /** Heading level that fits the page outline (default h2). */
  headingLevel?: "h1" | "h2" | "h3";
  className?: string;
}

/** "Nothing here yet" with a clear next step. Not for errors (use ErrorState). */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  headingLevel: Heading = "h2",
  className,
}: EmptyStateProps) {
  return (
    <div className={cx("mx-auto flex max-w-md flex-col items-center px-4 py-12 text-center", className)}>
      {Icon && (
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-brand-50 text-brand-600 ring-8 ring-brand-50/50">
          <Icon className="size-6" aria-hidden="true" />
        </div>
      )}
      <Heading className="text-lg font-semibold tracking-tight text-fg">{title}</Heading>
      {description && <p className="mt-1.5 text-sm text-fg-muted">{description}</p>}
      {action && <div className="mt-6 flex flex-wrap justify-center gap-3">{action}</div>}
    </div>
  );
}
