import { useQueryClient } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import { TIMEOUTS } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { ResumeOut } from "../../api/types";
import { useSessionMutation } from "../../session/useSessionMutation";
import { conversationKeys } from "../assistant/assistantQueries";
import { jobKeys } from "../jobs/jobQueries";
import { jobMatchKeys } from "../matches/jobMatchQueries";
import { useActiveResumeSelection } from "./activeResume";
import { resumeKeys } from "./resumeQueries";

/**
 * Resume writes. All three run the backend pipeline SYNCHRONOUSLY inside the request (see
 * backend/app/services/resume_service.py), so the response already holds the final statuses:
 *   POST /resumes/upload          validate -> store text -> extract profile -> embed
 *   POST /resumes/{id}/extract    extract profile again -> embed again
 *   POST /resumes/{id}/embedding  embed again (409 if there is no extracted profile)
 * The UI therefore never chains /extract or /embedding after an upload (that would repeat the
 * AI work), and none of these is ever started automatically. They use the long timeout because
 * extraction can involve a Gemini call, and like every POST they are never retried by the client.
 *
 *   DELETE /resumes/{id}          hard delete: text, profile, embedding and saved match runs
 *                                 (FK CASCADE); assistant conversations keep existing, unlinked
 *
 * Each mutation refreshes only the cache of the session it was STARTED in (useSessionMutation
 * skips the callbacks entirely if the user has switched session since).
 */

/** Upload one resume file. Input: the File; result: the stored resume with its statuses. */
export function useUploadResume() {
  const api = useApi();
  const queryClient = useQueryClient();
  const selection = useActiveResumeSelection();
  return useSessionMutation<ResumeOut, File>({
    mutationFn: (file, { sessionId }) => {
      const formData = new FormData();
      formData.append("file", file);
      return api.request<ResumeOut>("/resumes/upload", {
        method: "POST",
        formData,
        timeoutMs: TIMEOUTS.long,
        sessionId,
      });
    },
    // Show the new resume (the newest) and wait for the list to refresh, so the dashboard shows it
    // as soon as the upload completes.
    onSuccess: (_resume, _file, { sessionId }) => {
      selection.reset();
      return queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) });
    },
  });
}

/**
 * Permanently delete a resume. On success (in the session it was started in): drop the cached
 * profile and matches of that resume, forget it as the selection, and refresh the list. The
 * active resume then falls back to the newest remaining one, or to the empty state.
 * A 404 means it is already gone (or never was this session's): the list is refreshed too.
 */
export function useDeleteResume() {
  const api = useApi();
  const queryClient = useQueryClient();
  const selection = useActiveResumeSelection();
  const refreshAfter = (resumeId: string, sessionId: string) => {
    queryClient.removeQueries({ queryKey: jobMatchKeys.resume(sessionId, resumeId) }); // profile, matches, per-job results
    queryClient.removeQueries({ queryKey: jobKeys.resumeSearches(sessionId) }); // rankings made with it
    selection.forget(resumeId);
    // Conversations lose their link to a deleted resume.
    void queryClient.invalidateQueries({ queryKey: conversationKeys.all(sessionId) });
    return queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) });
  };
  return useSessionMutation<void, ResumeOut>({
    mutationFn: (resume, { sessionId }) =>
      api.request<void>(`/resumes/${encodeURIComponent(resume.id)}`, { method: "DELETE", sessionId }),
    onSuccess: (_none, resume, { sessionId }) => refreshAfter(resume.id, sessionId),
    onError: (error, resume, { sessionId }) =>
      error instanceof ApiError && error.status === 404 ? refreshAfter(resume.id, sessionId) : undefined,
  });
}

/** Re-run extraction (and then embedding) for a resume whose extraction failed or never ran. */
export function useRetryExtraction() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useSessionMutation<ResumeOut, string>({
    mutationFn: (resumeId, { sessionId }) =>
      api.request<ResumeOut>(`/resumes/${encodeURIComponent(resumeId)}/extract`, {
        method: "POST",
        timeoutMs: TIMEOUTS.long,
        sessionId,
      }),
    onSuccess: (_resume, resumeId, { sessionId }) => {
      // The profile changed: an AI explanation of the old one must not be shown again, and every
      // score, skill gap and ranking built on it is out of date.
      queryClient.removeQueries({ queryKey: jobMatchKeys.explanations(sessionId, resumeId) });
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) }),
        queryClient.invalidateQueries({ queryKey: jobMatchKeys.resume(sessionId, resumeId) }),
        queryClient.invalidateQueries({ queryKey: jobKeys.resumeSearches(sessionId) }),
      ]);
    },
  });
}

/** Re-create the embedding for a resume whose profile was extracted but whose embedding failed. */
export function useRetryEmbedding() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useSessionMutation<ResumeOut, string>({
    mutationFn: (resumeId, { sessionId }) =>
      api.request<ResumeOut>(`/resumes/${encodeURIComponent(resumeId)}/embedding`, {
        method: "POST",
        timeoutMs: TIMEOUTS.long,
        sessionId,
      }),
    onSuccess: (_resume, resumeId, { sessionId }) => {
      // Scores depend on the embedding.
      queryClient.removeQueries({ queryKey: jobMatchKeys.explanations(sessionId, resumeId) });
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: resumeKeys.list(sessionId) }),
        queryClient.invalidateQueries({ queryKey: jobMatchKeys.scores(sessionId, resumeId) }),
        queryClient.invalidateQueries({ queryKey: jobKeys.resumeSearches(sessionId) }),
      ]);
    },
  });
}
