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
