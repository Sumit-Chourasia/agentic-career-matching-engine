/**
 * MSW handlers for the job endpoints, for integration tests. Pass them to renderDashboard as
 * overrides. Responses are configured by each test; every request is logged.
 */
import { http, HttpResponse } from "msw";

import type {
  JobOut,
  OutreachDraft,
  RankedJob,
  SearchRequest,
  SearchResponse,
  SignalOut,
  SingleJobMatchResponse,
  SkillGapReport,
} from "../api/types";
import type { FakeError } from "./fakeBackend";
import { jobFixture, matchResultFixture } from "./fixtures";
import { TEST_API } from "./server";

export interface JobRequest {
  path: string;
  session: string | null;
  body: unknown;
}

type Outcome<T> = T | FakeError;

export interface FakeJobs {
  search?: (body: SearchRequest) => Outcome<SearchResponse>;
  job?: Outcome<JobOut>;
  match?: (resumeId: string, explain: boolean) => Outcome<SingleJobMatchResponse>;
  skillGap?: Outcome<SkillGapReport>;
  outreach?: (resumeId: string) => Outcome<OutreachDraft>;
  /** Holds back the answers to AI explanations and drafts until this promise resolves. */
  hold?: Promise<void>;
}

function answer(outcome: object | undefined) {
  if (!outcome) throw new Error("test did not configure this job endpoint");
  // A draft also has a "status" (text): only a NUMBER marks a simulated HTTP error.
  if ("status" in outcome && typeof outcome.status === "number" && "detail" in outcome) {
    return HttpResponse.json({ detail: outcome.detail } as object, { status: outcome.status });
  }
  return HttpResponse.json(outcome);
}

export function fakeJobs(config: FakeJobs) {
  const log: JobRequest[] = [];
  const record = async (request: Request) => {
    const body: unknown = request.method === "POST" ? await request.json() : undefined;
    log.push({ path: new URL(request.url).pathname, session: request.headers.get("X-Session-ID"), body });
    return body;
  };
  const handlers = [
    http.post(`${TEST_API}/jobs/search`, async ({ request }) =>
      answer(config.search?.((await record(request)) as SearchRequest)),
    ),
    http.get(`${TEST_API}/jobs/:id`, async ({ request }) => {
      await record(request);
      return answer(config.job);
    }),
    http.post(`${TEST_API}/resumes/:rid/jobs/:id/match`, async ({ request, params }) => {
      const body = (await record(request)) as { explain: boolean };
      if (body.explain) await config.hold;
      return answer(config.match?.(String(params.rid), body.explain));
    }),
    http.get(`${TEST_API}/resumes/:rid/jobs/:id/skill-gap`, async ({ request }) => {
      await record(request);
      return answer(config.skillGap);
    }),
    http.post(`${TEST_API}/resumes/:rid/jobs/:id/outreach`, async ({ request, params }) => {
      await record(request);
      await config.hold;
      return answer(config.outreach?.(String(params.rid)));
    }),
  ];
  return { log, handlers };
}

export const signal = (overrides: Partial<SignalOut> = {}): SignalOut => ({
  score: 80,
  status: "available",
  weight: 0.2,
  contribution: 16,
  detail: "detail",
  ...overrides,
});

export function rankedJobFixture(overrides: Partial<RankedJob> = {}): RankedJob {
  return {
    job: jobFixture(),
    match_score: 72.4,
    components: {},
    similarity: 0.7,
    matched_skills: ["python"],
    matched_required_skills: ["python"],
    matched_preferred_skills: [],
    partial_skills: [],
    missing_required_skills: ["postgresql"],
    missing_preferred_skills: [],
    explanation: [],
    ...overrides,
  };
}

export function searchFixture(overrides: Partial<SearchResponse> = {}): SearchResponse {
  return {
    query: null,
    mode: "semantic",
    skill_basis: "profile",
    query_skills: [],
    total: 1,
    candidate_pool_capped: false,
    page: 1,
    page_size: 10,
    results: [rankedJobFixture()],
    warnings: [],
    timings: { embedding_ms: 0, db_ms: 1, ranking_ms: 1, total_ms: 2 },
    ...overrides,
  };
}

export function singleMatchFixture(
  resumeId: string,
  overrides: Partial<SingleJobMatchResponse> = {},
): SingleJobMatchResponse {
  return {
    resume_id: resumeId,
    generated_at: "2026-12-01T10:00:00Z",
    query_basis: "resume_embedding",
    explanation_source: "deterministic",
    result: matchResultFixture({
      match_score: 66.6,
      components: {
        skills: signal({ score: 75, weight: 0.4706, contribution: 35.3, detail: "covers 1/2 required skills" }),
        semantic: signal({ score: 60, weight: 0.3529, contribution: 21.2, detail: "cosine similarity 0.700" }),
        experience: signal({
          score: null,
          status: "unavailable",
          weight: 0,
          contribution: 0,
          detail: "candidate experience not provided",
        }),
        recency: signal({ score: 90, weight: 0.1176, contribution: 10.6, detail: "posted 4 day(s) ago" }),
        salary: signal({
          score: null,
          status: "unknown",
          weight: 0.0588,
          contribution: 2.9,
          detail: "job does not post a salary",
        }),
      },
      why_relevant: ["Rule-based reason."],
      concerns: ["Missing required: postgresql."],
      preparation_topics: ["postgresql (learn)"],
      resume_evidence: [
        {
          job_skill: "python",
          resume_skill: "python",
          match: "exact",
          evidence_type: "explicitly_stated",
          quote: "Built Python APIs",
          contexts: ["professional"],
        },
      ],
    }),
    warnings: [],
    ...overrides,
  };
}

export function skillGapFixture(): SkillGapReport {
  const partial = {
    skill: "sql",
    required: true,
    status: "partial",
    related_skill: "mysql",
    partial_credit: 0.6,
    priority: "medium",
    reason: "Related to mysql.",
  } as const;
  return {
    job_id: 1,
    job_title: "Backend Engineer",
    company: "Northwind Labs",
    required_coverage_pct: 33.3,
    preferred_coverage_pct: null,
    existing_required: [
      { skill: "python", required: true, evidence_type: "explicitly_stated", evidence: "x", contexts: [], strength: "professional" },
    ],
    existing_preferred: [],
    // Like the real backend: a partly covered skill is ALSO listed under "missing".
    missing_required: [
      { skill: "kubernetes", required: true, status: "missing", priority: "high", reason: "Required skill." },
      partial,
    ],
    missing_preferred: [
      { skill: "terraform", required: false, status: "missing", priority: "low", reason: "Nice to have." },
    ],
    partial_matches: [partial],
    learning_sequence: [
      { order: 1, skill: "docker", kind: "prerequisite", priority: "high", unlocks: ["kubernetes"], reason: "Foundation for kubernetes." },
      { order: 2, skill: "kubernetes", kind: "learn", priority: "high", unlocks: [], reason: "Required skill." },
      { order: 3, skill: "sql", kind: "strengthen", priority: "medium", unlocks: [], reason: "Related to mysql." },
    ],
    notes: [],
  };
}

export function draftFixture(overrides: Partial<OutreachDraft> = {}): OutreachDraft {
  return {
    job_id: 1,
    job_title: "Backend Engineer",
    company: "Northwind Labs",
    message_type: "linkedin",
    tone: "professional",
    subject: null,
    body: "Hi [Recipient name], I build Python APIs. [Your name]",
    char_count: 53,
    grounded_on: { matched_skills: ["python"], missing_required: ["postgresql"] },
    missing_information: ["your name"],
    removed_claims: [],
    revision_used: false,
    source: "llm",
    status: "draft_not_sent",
    ...overrides,
  };
}
