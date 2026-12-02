/**
 * Test-only builders for backend responses. Typed against the GENERATED OpenAPI schema, so a
 * backend shape change breaks the typecheck here instead of silently passing tests. Never used
 * by application code.
 */
import type { HealthResponse, MatchResponse, MatchResult, ProfileResponse, ResumeOut, Schemas } from "../api/types";

export function healthFixture(overrides: Partial<HealthResponse> = {}): HealthResponse {
  return {
    status: "ok",
    database: { ok: true, pgvector: "0.8.7", jobs: 220, error: null, latency_ms: 3 },
    llm_configured: true,
    chat_model: "gemini-3.8-flash",
    embedding_model: "gemini-embedding-001",
    ...overrides,
  };
}

export function resumeFixture(overrides: Partial<ResumeOut> = {}): ResumeOut {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    filename: "jane-doe-resume.pdf",
    content_type: "application/pdf",
    page_count: 2,
    char_count: 5321,
    extraction_status: "succeeded",
    extraction_error: null,
    extraction_method: "llm",
    embedding_status: "succeeded",
    embedding_error: null,
    warnings: [],
    usage: null,
    has_profile: true,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-20T10:00:05Z",
    ...overrides,
  };
}

export function profileFixture(
  resumeId: string,
  profile: Partial<ProfileResponse["profile"]> = {},
  overrides: Partial<ProfileResponse> = {},
): ProfileResponse {
  return {
    resume_id: resumeId,
    extraction_method: "llm",
    model: "gemini-3.8-flash",
    warnings: [],
    profile,
    ...overrides,
  };
}

export function skill(name: string): Schemas["Skill"] {
  return { name, normalized_name: name.toLowerCase(), confidence: 0.9, evidence_type: "explicitly_stated" };
}

export function jobFixture(overrides: Partial<Schemas["JobOut"]> = {}): Schemas["JobOut"] {
  return {
    id: 1,
    source: "synthetic",
    external_id: "syn-1",
    source_url: null,
    title: "Backend Engineer",
    company: "Northwind Labs",
    description: "Build APIs.",
    required_skills: ["python", "postgresql"],
    preferred_skills: ["docker"],
    experience_min: 2,
    experience_max: 5,
    salary_min: null,
    salary_max: null,
    location: "Berlin",
    remote_type: "hybrid",
    employment_type: "full_time",
    company_size: null,
    industry: null,
    date_posted: "2026-11-01",
    is_synthetic: true,
    seniority: "mid",
    has_embedding: true,
    ...overrides,
  };
}

export function matchResultFixture(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    job: jobFixture(),
    match_score: 81.6,
    components: {},
    matched_required_skills: ["python"],
    matched_preferred_skills: ["docker"],
    partial_skills: [],
    missing_required_skills: ["postgresql"],
    missing_preferred_skills: [],
    resume_evidence: [],
    why_relevant: [],
    concerns: [],
    preparation_topics: [],
    score_breakdown: [],
    ...overrides,
  };
}

export function matchResponseFixture(resumeId: string, overrides: Partial<MatchResponse> = {}): MatchResponse {
  return {
    resume_id: resumeId,
    generated_at: "2026-11-21T09:30:00Z",
    mode: "semantic",
    query_basis: "resume_embedding",
    explanation_source: "deterministic",
    applied_filters: {},
    filter_notes: [],
    total_candidates: 220,
    results: [matchResultFixture()],
    warnings: [],
    usage: null,
    timings: { embedding_ms: 0, db_ms: 40, ranking_ms: 5, total_ms: 45 },
    ...overrides,
  };
}
