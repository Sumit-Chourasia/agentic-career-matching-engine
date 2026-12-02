import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ApiProvider } from "../api/ApiProvider";
import type { ApiClient } from "../api/client";
import { TooltipProvider } from "../components/ui/Tooltip";
import { AssistantProvider } from "../features/assistant/assistantState";
import { JobSearchProvider } from "../features/jobs/jobSearchState";
import { ActiveResumeProvider } from "../features/resumes/activeResume";
import { SessionProvider } from "../session/SessionProvider";
import type { SessionStore } from "../session/sessionStore";

/** All app-wide providers in one place; tests pass their own instances. */
export function AppProviders({
  queryClient,
  apiClient,
  sessionStore,
  children,
}: {
  queryClient: QueryClient;
  apiClient: ApiClient;
  sessionStore: SessionStore;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={apiClient}>
        <SessionProvider store={sessionStore}>
          <ActiveResumeProvider>
            <JobSearchProvider>
              <AssistantProvider>
                <TooltipProvider>{children}</TooltipProvider>
              </AssistantProvider>
            </JobSearchProvider>
          </ActiveResumeProvider>
        </SessionProvider>
      </ApiProvider>
    </QueryClientProvider>
  );
}
