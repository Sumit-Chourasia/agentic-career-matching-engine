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
