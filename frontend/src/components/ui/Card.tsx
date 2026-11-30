import type { ComponentPropsWithRef, ElementType, ReactNode } from "react";

import { cx } from "./cx";

type CardProps = ComponentPropsWithRef<"div"> & {
  /** Render as a landmark-capable element, e.g. "section" or "article". */
  as?: "div" | "section" | "article";
};

/** The standard content surface. Padding lives in CardHeader/CardBody so they compose. */
export function Card({ as = "div", className, ...props }: CardProps) {
  const Component: ElementType = as;
  return <Component className={cx("rounded-card border border-line bg-surface shadow-card", className)} {...props} />;
}

interface CardHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons etc. aligned to the right of the title. */
  actions?: ReactNode;
  /** Heading level that fits the page outline (default h2). */
  headingLevel?: "h2" | "h3";
  /** Id for the heading, e.g. to aria-labelledby the Card. */
  titleId?: string;
  className?: string;
}

export function CardHeader({
  title,
  description,
  actions,
  headingLevel: Heading = "h2",
  titleId,
  className,
}: CardHeaderProps) {
  return (
    <div className={cx("flex items-start justify-between gap-4 px-5 pt-5 sm:px-6", className)}>
      <div className="min-w-0">
        <Heading id={titleId} className="text-lg font-semibold tracking-tight text-fg">
          {title}
        </Heading>
        {description && <p className="mt-1 text-sm text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardBody({ className, ...props }: ComponentPropsWithRef<"div">) {
  return <div className={cx("px-5 py-5 sm:px-6", className)} {...props} />;
}
