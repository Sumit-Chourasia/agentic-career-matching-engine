import { useQuery } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import { fetchHealth } from "../../api/health";
import { publicQueryKey } from "../../session/queryKeys";

/** Public data: the key deliberately carries no session id. */
export const HEALTH_QUERY_KEY = publicQueryKey("health");
export const HEALTH_REFRESH_MS = 30_000;

/** Backend health, refreshed every 30 s. Not session-scoped (/health is public). */
export function useHealth() {
  const api = useApi();
  return useQuery({
    queryKey: HEALTH_QUERY_KEY,
    queryFn: ({ signal }) => fetchHealth(api, signal),
    refetchInterval: HEALTH_REFRESH_MS,
    staleTime: 15_000,
  });
}
