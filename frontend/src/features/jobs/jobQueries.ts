import { useQuery } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import { TIMEOUTS } from "../../api/client";
import type { JobOut, SearchRequest, SearchResponse } from "../../api/types";
import { publicQueryKey, sessionIdOf, sessionQueryKey } from "../../session/queryKeys";
import { useSession } from "../../session/SessionProvider";

const FIVE_MINUTES = 300_000;

export const jobKeys = {
  detail: (jobId: number) => publicQueryKey("jobs", jobId),
  publicSearch: (body: SearchRequest) => publicQueryKey("job-search", body),
  /** Prefix of every resume-based search of a session. */
  resumeSearches: (sessionId: string) => sessionQueryKey(sessionId, "job-search"),
  resumeSearch: (sessionId: string, body: SearchRequest) => sessionQueryKey(sessionId, "job-search", body),
};

/*
 * POST /jobs/search only reads data, so it is a query: results are cached and paging back is free.
 * A typed search costs the backend one AI embedding request, so cached pages stay fresh for five
 * minutes and are not refetched just because the network came back.
 */
const searchOptions = { staleTime: FIVE_MINUTES, refetchOnReconnect: false } as const;

/** Search with a resume (session data) or without one (public: no session key is sent). */
export function useJobSearchResults(body: SearchRequest, enabled: boolean) {
  const api = useApi();
  const { sessionId } = useSession();
  const withResume = Boolean(body.resume_id);
  const common = { method: "POST", json: body, timeoutMs: TIMEOUTS.search } as const;

  const personal = useQuery({
    queryKey: jobKeys.resumeSearch(sessionId, body),
    queryFn: ({ queryKey, signal }) =>
      api.request<SearchResponse>("/jobs/search", { ...common, sessionId: sessionIdOf(queryKey), signal }),
    enabled: enabled && withResume,
    ...searchOptions,
  });
  const anonymous = useQuery({
    queryKey: jobKeys.publicSearch(body),
    queryFn: ({ signal }) => api.request<SearchResponse>("/jobs/search", { ...common, session: false, signal }),
    enabled: enabled && !withResume,
    ...searchOptions,
  });
  return withResume ? personal : anonymous;
}

/** GET /jobs/{id}: public. */
export function useJob(jobId: number) {
  const api = useApi();
  return useQuery({
    queryKey: jobKeys.detail(jobId),
    queryFn: ({ signal }) => api.request<JobOut>(`/jobs/${jobId}`, { session: false, signal }),
    staleTime: FIVE_MINUTES,
  });
}
