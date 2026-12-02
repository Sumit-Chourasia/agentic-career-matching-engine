import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import { TIMEOUTS } from "../../api/client";
import type { OutreachDraft, OutreachRequest, ResumeOut, SingleJobMatchRequest, SingleJobMatchResponse, SkillGapReport } from "../../api/types";
import { sessionIdOf, sessionQueryKey } from "../../session/queryKeys";
import { useSession } from "../../session/SessionProvider";
import { useSessionMutation } from "../../session/useSessionMutation";

const FIVE_MINUTES = 300_000;

/** Everything about one resume and one job. All keys carry the session id and the resume id. */
export const jobMatchKeys = {
  /** Prefix of EVERYTHING cached for one resume (profile, saved matches, per-job results). */
  resume: (sessionId: string, resumeId: string) => sessionQueryKey(sessionId, "resumes", resumeId),
  scores: (sessionId: string, resumeId: string) => sessionQueryKey(sessionId, "resumes", resumeId, "job-match"),
  explanations: (sessionId: string, resumeId: string) => sessionQueryKey(sessionId, "resumes", resumeId, "job-match-ai"),
  score: (sessionId: string, resumeId: string, jobId: number) =>
    sessionQueryKey(sessionId, "resumes", resumeId, "job-match", jobId),
  explanation: (sessionId: string, resumeId: string, jobId: number) =>
    sessionQueryKey(sessionId, "resumes", resumeId, "job-match-ai", jobId),
  skillGap: (sessionId: string, resumeId: string, jobId: number) =>
    sessionQueryKey(sessionId, "resumes", resumeId, "skill-gap", jobId),
};

const path = (resumeId: string, jobId: number, action: string) =>
  `/resumes/${encodeURIComponent(resumeId)}/jobs/${jobId}/${action}`;

/**
 * Scoring never uses the AI chat model (explain: false), but the backend CREATES the resume's
 * embedding with Gemini if it is missing. So it may only run by itself when the embedding exists.
 */
export function canScoreWithoutAi(resume: ResumeOut): boolean {
  return resume.embedding_status === "succeeded";
}

/** The score for one job. Only reads, so it is a query even though the API uses POST. */
export function useJobMatch(resumeId: string, jobId: number, enabled: boolean) {
  const api = useApi();
  const { sessionId } = useSession();
  return useQuery({
    queryKey: jobMatchKeys.score(sessionId, resumeId, jobId),
    queryFn: ({ queryKey, signal }) =>
      api.request<SingleJobMatchResponse>(path(resumeId, jobId, "match"), {
        method: "POST",
        json: { explain: false } satisfies SingleJobMatchRequest,
        timeoutMs: TIMEOUTS.long,
        sessionId: sessionIdOf(queryKey),
        signal,
      }),
    enabled,
    staleTime: FIVE_MINUTES,
    refetchOnReconnect: false,
  });
}

/**
 * The AI explanation, requested only by a click. The answer is cached per session, resume and job,
 * so leaving the page and coming back does not cost a second AI request.
 */
export function useJobExplanation(resumeId: string, jobId: number) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { sessionId } = useSession();
  const cached = useQuery<SingleJobMatchResponse>({
    queryKey: jobMatchKeys.explanation(sessionId, resumeId, jobId),
    queryFn: () => Promise.reject(new Error("The AI explanation is only written by a click")),
    enabled: false,
    staleTime: Infinity,
  });
  const generate = useSessionMutation<SingleJobMatchResponse>({
    mutationFn: (_input, context) =>
      api.request<SingleJobMatchResponse>(path(resumeId, jobId, "match"), {
        method: "POST",
        json: { explain: true } satisfies SingleJobMatchRequest,
        timeoutMs: TIMEOUTS.long,
        sessionId: context.sessionId,
      }),
    onSuccess: (data, _input, context) =>
      queryClient.setQueryData(jobMatchKeys.explanation(context.sessionId, resumeId, jobId), data),
  });
  return { explanation: cached.data, generate };
}

/** Rule-based on the backend: no AI is ever used. */
export function useSkillGap(resumeId: string, jobId: number) {
  const api = useApi();
  const { sessionId } = useSession();
  return useQuery({
    queryKey: jobMatchKeys.skillGap(sessionId, resumeId, jobId),
    queryFn: ({ queryKey, signal }) =>
      api.request<SkillGapReport>(path(resumeId, jobId, "skill-gap"), { sessionId: sessionIdOf(queryKey), signal }),
    staleTime: FIVE_MINUTES,
  });
}

/** Writes a draft. The backend neither sends nor stores it. */
export function useOutreachDraft(resumeId: string, jobId: number, onDraft: (draft: OutreachDraft) => void) {
  const api = useApi();
  return useSessionMutation<OutreachDraft, OutreachRequest>({
    mutationFn: (body, { sessionId }) =>
      api.request<OutreachDraft>(path(resumeId, jobId, "outreach"), {
        method: "POST",
        json: body,
        timeoutMs: TIMEOUTS.long,
        sessionId,
      }),
    onSuccess: (draft) => onDraft(draft),
  });
}
