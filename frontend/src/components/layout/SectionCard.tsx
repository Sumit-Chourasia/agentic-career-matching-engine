import { type ReactNode, useId } from "react";

import { ErrorBoundary } from "../ErrorBoundary";
import { Card, CardBody, CardHeader } from "../ui/Card";

interface SectionCardProps {
  /** Anchor id, so links can target the section (e.g. "#matches"). */
  id?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** True while the section's data loads: exposed as aria-busy for assistive technology. */
  busy?: boolean;
  children: ReactNode;
}

/**
 * One page section card (dashboard, profile): a labelled <section> landmark with a header, plus an error boundary so a
 * render failure stays inside this card. Loading, empty and error STATES are decided by the
 * section's content component, which knows what its data means.
 */
export function SectionCard({ id, title, description, actions, busy = false, children }: SectionCardProps) {
  const titleId = useId();
  return (
    <Card as="section" id={id} aria-labelledby={titleId} aria-busy={busy || undefined} className="scroll-mt-24">
      <CardHeader title={title} titleId={titleId} description={description} actions={actions} />
      <CardBody>
        <ErrorBoundary title={`Could not show “${title}”`}>{children}</ErrorBoundary>
      </CardBody>
    </Card>
  );
}
