import { Compass } from "lucide-react";
import { Link } from "react-router";

import { buttonClasses } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";

export function NotFoundPage() {
  return (
    <EmptyState
      icon={Compass}
      headingLevel="h1"
      title="Page not found"
      description="That page doesn't exist."
      action={
        <Link to="/" className={buttonClasses({ variant: "secondary" })}>
          Back to dashboard
        </Link>
      }
    />
  );
}
