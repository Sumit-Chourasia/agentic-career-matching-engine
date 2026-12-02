import { createContext, type ReactNode, useContext, useState } from "react";

import type { SearchRequest } from "../../api/types";
import { useSession } from "../../session/SessionProvider";
import { EMPTY_CRITERIA, type SearchCriteria } from "./searchRequest";

/** The search that is currently applied (not what is half-typed in the form). */
export interface JobSearch {
  criteria: SearchCriteria;
  sort: SearchRequest["sort"];
  page: number;
  /** Rank with the active resume, or search without any resume. */
  useResume: boolean;
}

const INITIAL: JobSearch = { criteria: EMPTY_CRITERIA, sort: "relevance", page: 1, useResume: true };

interface JobSearchContextValue {
  search: JobSearch;
  update: (patch: Partial<JobSearch>) => void;
}

const JobSearchContext = createContext<JobSearchContextValue | null>(null);

/**
 * Keeps the applied search above the routes, so going to a job and back does not lose it. Like the
 * active resume, it is stamped with its session: a session switch starts from a blank search.
 */
export function JobSearchProvider({ children }: { children: ReactNode }) {
  const { sessionId } = useSession();
  const [state, setState] = useState({ sessionId, search: INITIAL });
  if (state.sessionId !== sessionId) setState({ sessionId, search: INITIAL });

  const value: JobSearchContextValue = {
    search: state.sessionId === sessionId ? state.search : INITIAL,
    update: (patch) =>
      setState((s) => (s.sessionId === sessionId ? { ...s, search: { ...s.search, ...patch } } : s)),
  };
  return <JobSearchContext.Provider value={value}>{children}</JobSearchContext.Provider>;
}

export function useJobSearch(): JobSearchContextValue {
  const value = useContext(JobSearchContext);
  if (!value) throw new Error("useJobSearch must be used inside <JobSearchProvider>");
  return value;
}
