import { z } from "zod";

/** uvicorn's default port, used by the backend README and `npm run gen:api`. */
export const DEFAULT_API_BASE_URL = "http://localhost:8000";

const ApiBaseUrl = z.url({ protocol: /^https?$/ });

/**
 * Resolves VITE_API_BASE_URL (validated) or falls back to the local default.
 * Fails loudly at startup on a malformed value instead of producing broken requests later.
 */
export function resolveApiBaseUrl(raw: string | undefined = import.meta.env.VITE_API_BASE_URL): string {
  const value = raw?.trim() || DEFAULT_API_BASE_URL;
  const parsed = ApiBaseUrl.safeParse(value);
  if (!parsed.success) {
    throw new Error(`VITE_API_BASE_URL must be an http(s) URL, got "${value}"`);
  }
  return parsed.data.replace(/\/+$/, "");
}
