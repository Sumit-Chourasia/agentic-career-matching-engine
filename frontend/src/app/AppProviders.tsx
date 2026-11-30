import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ApiProvider } from "../api/ApiProvider";
import type { ApiClient } from "../api/client";
import { TooltipProvider } from "../components/ui/Tooltip";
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
          <TooltipProvider>{children}</TooltipProvider>
        </SessionProvider>
      </ApiProvider>
    </QueryClientProvider>
  );
}
