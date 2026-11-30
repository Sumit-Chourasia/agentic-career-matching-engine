import type { ReactNode } from "react";

import { cx } from "../ui/cx";

/** Centered, width-capped column with the shell's horizontal rhythm. Used by the header, main and footer. */
export function PageContainer({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("mx-auto w-full max-w-page px-4 sm:px-6 lg:px-8", className)}>{children}</div>;
}

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Small label above the title, e.g. a section name. */
  eyebrow?: ReactNode;
  /** Primary page actions; they wrap under the title on small screens. */
  actions?: ReactNode;
  className?: string;
}

/** The page's single h1, with an optional description and actions. */
export function PageHeader({ title, description, eyebrow, actions, className }: PageHeaderProps) {
  return (
    <header className={cx("flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-brand-700">{eyebrow}</p>}
        <h1 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">{title}</h1>
        {description && <p className="mt-2 max-w-prose text-base text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Vertical rhythm between the sections of a page. */
export function PageStack({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("space-y-8", className)}>{children}</div>;
}
