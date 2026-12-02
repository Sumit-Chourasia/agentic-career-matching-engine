import { useQuery } from "@tanstack/react-query";

import { useApi } from "../../api/ApiProvider";
import type { ProfileResponse, ResumeOut } from "../../api/types";
import { sessionIdOf, sessionQueryKey } from "../../session/queryKeys";
import { useSession } from "../../session/SessionProvider";

/** Query keys for resume data. Every key embeds the session id (see session/queryKeys.ts). */
export const resumeKeys = {
  list: (sessionId: string) => sessionQueryKey(sessionId, "resumes"),
  profile: (sessionId: string, resumeId: string) => sessionQueryKey(sessionId, "resumes", resumeId, "profile"),
};

/**
 * The backend only serves a profile once extraction has succeeded (otherwise 409), so callers
 * use this to avoid a request whose answer is already known.
 */
export function hasExtractedProfile(resume: ResumeOut): boolean {
  return resume.extraction_status === "succeeded" && resume.has_profile;
}

/** GET /resumes: this session's resumes, newest first (the backend orders by created_at desc). */
export function useResumes() {
  const api = useApi();
  const { sessionId } = useSession();
  return useQuery({
    queryKey: resumeKeys.list(sessionId),
    queryFn: ({ queryKey, signal }) => api.request<ResumeOut[]>("/resumes", { sessionId: sessionIdOf(queryKey), signal }),
  });
}

/** GET /resumes/{id}/profile, only for a resume whose extraction succeeded. */
export function useResumeProfile(resume: ResumeOut | undefined) {
  const api = useApi();
  const { sessionId } = useSession();
  const resumeId = resume?.id ?? "";
  return useQuery({
    queryKey: resumeKeys.profile(sessionId, resumeId),
    queryFn: ({ queryKey, signal }) =>
      api.request<ProfileResponse>(`/resumes/${encodeURIComponent(resumeId)}/profile`, {
        sessionId: sessionIdOf(queryKey),
        signal,
      }),
    enabled: resume !== undefined && hasExtractedProfile(resume),
  });
}
