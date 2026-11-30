import { PageHeader, PageStack } from "../components/layout/Page";
import { HealthStatus } from "../features/health/HealthStatus";

/**
 * Foundation placeholder. It shows only live backend status -- no sample jobs, scores or AI
 * output -- and says plainly that product screens arrive in later phases.
 */
export function HomePage() {
  return (
    <PageStack>
      <PageHeader
        title="Dashboard"
        description="Frontend foundation is in place. Resume upload, job discovery, matching and the career assistant are added in the next phases."
      />
      <HealthStatus variant="detailed" />
    </PageStack>
  );
}
