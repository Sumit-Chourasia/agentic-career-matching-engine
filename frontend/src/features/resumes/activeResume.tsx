import type { UseQueryResult } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

import type { ResumeOut } from "../../api/types";
import { useSession } from "../../session/SessionProvider";
import { useResumes } from "./resumeQueries";

/**
 * Which resume the dashboard and profile show ("the active resume").
 *
 * The user's choice is only a PREFERENCE: it is always resolved against the current session's
 * GET /resumes list. A selected id that is not in that list (deleted, or never this session's)
 * falls back to the newest resume, so the app never requests a resume id the list did not return.
 *
 * The choice lives in memory, above the routes (so it survives moving between pages), and is
 * stamped with the session it was made in. A session switch resets it, and a stamp from another
 * session is ignored even before that reset lands. It is deliberately not put in the URL: a stale
 * ?resume= would outlive a session switch in the address bar and history.
 */

export type ActiveResume =
  | { status: "loading" }
  | { status: "error" }
  | { status: "none" }
  | { status: "ready"; resume: ResumeOut; isNewest: boolean };

/** Pure resolution: the selected resume if this list contains it, otherwise the newest. */
export function resolveActiveResume(query: UseQueryResult<ResumeOut[]>, selectedId: string | null): ActiveResume {
  if (query.isPending) return { status: "loading" };
  if (query.isError) return { status: "error" };
  const resumes = query.data; // newest first (backend order)
  const newest = resumes[0];
  if (!newest) return { status: "none" };
  const selected = selectedId === null ? undefined : resumes.find((r) => r.id === selectedId);
  const resume = selected ?? newest;
  return { status: "ready", resume, isNewest: resume.id === newest.id };
}

interface Selection {
  sessionId: string;
  resumeId: string | null;
}

interface ActiveResumeSelection {
  /** The id the user chose in THIS session, or null (meaning: the newest resume). */
  selectedId: string | null;
  select: (resumeId: string) => void;
  /** Back to "newest" (e.g. after an upload, so the new resume is shown). */
  reset: () => void;
  /** Drop the selection if it points at this resume (e.g. after deleting it). */
  forget: (resumeId: string) => void;
}

const SelectionContext = createContext<ActiveResumeSelection | null>(null);

export function ActiveResumeProvider({ children }: { children: ReactNode }) {
  const { sessionId } = useSession();
  const [selection, setSelection] = useState<Selection>({ sessionId, resumeId: null });

  // Session switch: reset during render (React's "adjust state when a prop changes" pattern),
  // so no render ever combines the new session with the old selection.
  if (selection.sessionId !== sessionId) setSelection({ sessionId, resumeId: null });

  const select = useCallback((resumeId: string) => setSelection({ sessionId, resumeId }), [sessionId]);
  const reset = useCallback(() => setSelection((s) => ({ ...s, resumeId: null })), []);
  const forget = useCallback(
    (resumeId: string) => setSelection((s) => (s.resumeId === resumeId ? { ...s, resumeId: null } : s)),
    [],
  );

  const value = useMemo<ActiveResumeSelection>(
    () => ({
      // Defence in depth: a selection stamped for another session is never returned.
      selectedId: selection.sessionId === sessionId ? selection.resumeId : null,
      select,
      reset,
      forget,
    }),
    [selection, sessionId, select, reset, forget],
  );
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useActiveResumeSelection(): ActiveResumeSelection {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("useActiveResumeSelection must be used inside <ActiveResumeProvider>");
  return value;
}

/** The session's resume list plus the resolved active resume. */
export function useActiveResume() {
  const resumes = useResumes();
  const { selectedId, select } = useActiveResumeSelection();
  return { resumes, active: resolveActiveResume(resumes, selectedId), select };
}
