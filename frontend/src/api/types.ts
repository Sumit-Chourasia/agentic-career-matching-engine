/**
 * Convenience aliases onto the GENERATED OpenAPI types (src/api/generated/schema.d.ts).
 * Never hand-write API shapes here -- regenerate with `npm run gen:api` instead.
 */
import type { components } from "./generated/schema";

export type Schemas = components["schemas"];

export type HealthResponse = Schemas["HealthResponse"];
export type ErrorResponse = Schemas["ErrorResponse"];
export type InternalErrorResponse = Schemas["InternalErrorResponse"];
export type HTTPValidationError = Schemas["HTTPValidationError"];

// Resumes (GET /resumes, GET /resumes/{id}, GET /resumes/{id}/profile)
export type ResumeOut = Schemas["ResumeOut"];
export type ProfileResponse = Schemas["ProfileResponse"];
export type CandidateProfile = Schemas["CandidateProfile"];
export type ProfileSkill = Schemas["Skill"];
export type Position = Schemas["Position"];
export type Education = Schemas["Education"];

// Matching (POST /resumes/{id}/match, GET /resumes/{id}/matches)
export type MatchRequest = Schemas["MatchRequest"];
export type MatchResponse = Schemas["MatchResponse"];
export type MatchResult = Schemas["MatchResult"];

// Jobs and search (GET /jobs/{id}, POST /jobs/search)
export type JobOut = Schemas["JobOut"];
export type SearchRequest = Schemas["SearchRequest"];
export type SearchFilters = Schemas["SearchFilters"];
export type SearchResponse = Schemas["SearchResponse"];
export type RankedJob = Schemas["RankedJob"];
export type SignalOut = Schemas["SignalOut"];

// One job for one resume (match, skill gap, outreach draft)
export type SingleJobMatchRequest = Schemas["SingleJobMatchRequest"];
export type SingleJobMatchResponse = Schemas["SingleJobMatchResponse"];
export type SkillGapReport = Schemas["SkillGapReport"];
export type GapItem = Schemas["GapItem"];
export type ExistingSkill = Schemas["ExistingSkill"];
export type OutreachRequest = Schemas["OutreachRequest"];
export type OutreachDraft = Schemas["OutreachDraftOut"];

// Career assistant (/agent/...)
export type AgentReply = Schemas["AgentReply"];
export type ConversationOut = Schemas["ConversationOut"];
export type ConversationDetail = Schemas["ConversationDetail"];
export type MessageOut = Schemas["MessageOut"];
