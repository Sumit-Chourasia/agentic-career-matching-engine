import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import { TIMEOUTS } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { MatchRequest, MatchResponse } from "../../api/types";
import { sessionIdOf, sessionQueryKey } from "../../session/queryKeys";
import { useSession } from "../../session/SessionProvider";
import { useSessionMutation } from "../../session/useSessionMutation";
import { resumeKeys } from "../resumes/resumeQueries";

export const matchKeys = {
  latest: (sessionId: string, resumeId: string) => sessionQueryKey(sessionId, "resumes", resumeId, "matches"),
};

/**
 * The dashboard's "Find matches" request. explain=false means the backend ranks jobs with its
 * deterministic scoring and rule-based explanations: no Gemini chat call is made, so a click
 * costs no AI usage and returns quickly. limit and apply_profile_filters are the API defaults,
 * spelled out so the request is self-explanatory.
 */
export const DASHBOARD_MATCH_REQUEST: MatchRequest = { limit: 5, apply_profile_filters: true, explain: false };

/**
 * GET /resumes/{id}/matches: the most recent saved match run, or null if none exists yet.
 *
 * The backend answers 404 both for "no match run yet" and for "not your resume". The id always
 * comes from this session's own GET /resumes list, so here a 404 means "no matches yet". If the
 * resume was deleted meanwhile, "Find matches" reports it and refreshes the resume list.
 */
export function useLatestMatches(resumeId: string | undefined, enabled: boolean) {
  const api = useApi();
  const { sessionId } = useSession();
  const id = resumeId ?? "";
  return useQuery({
    queryKey: matchKeys.latest(sessionId, id),
    queryFn: async ({ queryKey, signal }): Promise<MatchResponse | null> => {
      try {
        return await api.request<MatchResponse>(`/resumes/${encodeURIComponent(id)}/matches`, {
          sessionId: sessionIdOf(queryKey),
          signal,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: resumeId !== undefined && enabled,
  });
}

/**
 * POST /resumes/{id}/match, started only by an explicit user action. The result is written to
 * the latest-matches cache entry of the session the request was started in (never another).
 */
export function useGenerateMatches() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useSessionMutation<MatchResponse, string>({
    mutationFn: (resumeId, { sessionId }) =>
      api.request<MatchResponse>(`/resumes/${encodeURIComponent(resumeId)}/match`, {
        method: "POST",
        json: DASHBOARD_MATCH_REQUEST,
        timeoutMs: TIMEOUTS.long,
        sessionId,
      }),
    onSuccess: (data, resumeId, { sessionId }) => {
      queryClient.setQueryData(matchKeys.latest(sessionId, resumeId), data);
    },
    onError: (error, _resumeId, { sessionId }) => {
      // The resume no longer exists for this session: refresh the list so the dashboard catches up.
      if (error instanceof ApiError && error.status === 404) {
        return queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) });
      }
      return undefined;
    },
  });
}
