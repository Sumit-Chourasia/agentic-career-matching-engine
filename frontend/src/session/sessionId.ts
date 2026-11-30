import { z } from "zod";

/** Must match the backend's check in backend/app/api/deps.py (_SESSION_RE). */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export const SessionIdSchema = z
  .string()
  .trim()
  .regex(SESSION_ID_PATTERN, "A session key is 16-64 characters: letters, digits, '-' or '_'.");

/** 32 random bytes -> 43-char unpadded base64url string (256 bits of entropy). */
export function generateSessionId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isValidSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}
