import { HealthStatus } from "../features/health/HealthStatus";

/**
 * Foundation placeholder. It shows only live backend status -- no sample jobs, scores or AI
 * output -- and says plainly that product screens arrive in later phases.
 */
export function HomePage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Dashboard</h1>
        <p className="mt-1 text-sm text-slate-600">
          Frontend foundation is in place. Resume upload, job discovery, matching and the career assistant are
          added in the next phases.
        </p>
      </div>
      <HealthStatus variant="detailed" />
    </div>
  );
}
