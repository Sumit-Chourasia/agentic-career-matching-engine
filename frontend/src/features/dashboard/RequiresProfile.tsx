import type { ReactNode } from "react";

import type { ResumeOut } from "../../api/types";
import { SkeletonText } from "../../components/ui/Skeleton";
import { hasExtractedProfile } from "../resumes/resumeQueries";
import type { ActiveResume } from "../resumes/activeResume";

interface RequiresProfileProps {
  active: ActiveResume;
  /** What this section will show once a resume exists. */
  noResumeText: string;
  /** Rendered only for a resume whose profile was successfully extracted. */
  children: (resume: ResumeOut) => ReactNode;
}

/**
 * Gate for sections that need the active resume's extracted profile (skills, matches).
 * Until that exists it shows why not, and the section makes no request of its own (the backend
 * would answer 409 for a profile that was not extracted).
 */
export function RequiresProfile({ active, noResumeText, children }: RequiresProfileProps) {
  switch (active.status) {
    case "loading":
      return <SkeletonText lines={3} />;
    case "error":
      return <Note>Available once your resumes load.</Note>;
    case "none":
      return <Note>{noResumeText}</Note>;
    case "ready": {
      const { resume } = active;
      if (hasExtractedProfile(resume)) return <>{children(resume)}</>;
      if (resume.extraction_status === "failed") {
        return <Note>Profile extraction failed for the selected resume, so there is no profile to use yet.</Note>;
      }
      if (resume.extraction_status === "pending") return <Note>The selected resume is still being processed.</Note>;
      return <Note>The selected resume has no extracted profile.</Note>;
    }
  }
}

function Note({ children }: { children: string }) {
  return <p className="text-sm text-fg-muted">{children}</p>;
}
