import { QueryClient } from "@tanstack/react-query";

/**
 * Shared TanStack Query configuration.
 * - retry: false for queries AND mutations. Safe retries (GET only, transient failures) live in
 *   the API client, so there is exactly one retry layer; mutations are never retried because a
 *   repeated POST/DELETE may not be idempotent.
 * - staleTime 30 s: avoids refetch storms when components remount; explicit invalidation after
 *   mutations keeps data fresh.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
      },
      mutations: { retry: false },
    },
  });
}
