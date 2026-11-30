import { BriefcaseBusiness } from "lucide-react";
import { NavLink, Outlet } from "react-router";

import { HealthStatus } from "../features/health/HealthStatus";
import { SessionDialog } from "../features/session/SessionDialog";

/** Minimal responsive frame; navigation grows as later phases add routes. */
export function AppShell() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <NavLink to="/" className="flex items-center gap-2 text-slate-900">
            <BriefcaseBusiness className="h-6 w-6 text-indigo-600" aria-hidden="true" />
            <span className="text-lg font-semibold tracking-tight">Career Agent</span>
          </NavLink>
          <nav aria-label="Main" className="flex items-center gap-1 text-sm">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                `rounded-md px-3 py-1.5 font-medium ${isActive ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-100"}`
              }
            >
              Dashboard
            </NavLink>
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <HealthStatus variant="compact" />
            <SessionDialog />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 bg-white">
        <p className="mx-auto max-w-6xl px-4 py-4 text-xs text-slate-500 sm:px-6">
          Job listings in this demo are synthetic and do not represent real vacancies.
        </p>
      </footer>
    </div>
  );
}
