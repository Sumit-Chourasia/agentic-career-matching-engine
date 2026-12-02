import { ApiError } from "../../api/errors";

/** Plain words for the errors every "this resume + this job" request can return. */
export function resumeJobMessage(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.status === 404) return "This resume or job no longer exists.";
  if (error.status === 409) return "This resume has no extracted profile right now.";
  return undefined;
}
