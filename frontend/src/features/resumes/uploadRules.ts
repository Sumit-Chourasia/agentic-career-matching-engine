/**
 * Client-side pre-checks that mirror the backend's rules (backend/app/services/document_service.py):
 * the extension decides the type (.pdf or .txt, case-insensitive), the file must not be empty,
 * and it must fit MAX_UPLOAD_BYTES (5 MB by default). They only save a round trip: the server
 * remains the authority and re-checks everything (it also rejects scanned PDFs, PDFs over 15
 * pages, mislabelled files, ...), and its error messages are shown as-is.
 */

export const ACCEPTED_EXTENSIONS = [".pdf", ".txt"] as const;

/** For the file input's `accept`: extensions plus their MIME types, so pickers filter correctly. */
export const ACCEPT_ATTRIBUTE = ".pdf,.txt,application/pdf,text/plain";

/** The backend default (MAX_UPLOAD_BYTES=5242880). If a server allows more, its own 413 still applies. */
export const MAX_RESUME_BYTES = 5 * 1024 * 1024;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot).toLowerCase();
}

/** Returns a user-facing problem with the file, or null if it may be uploaded. */
export function validateResumeFile(file: Pick<File, "name" | "size">): string | null {
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
    return "Only .pdf and .txt resumes are supported.";
  }
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_RESUME_BYTES) {
    // Not "5 MB; the limit is 5 MB": rounded sizes just over the limit would read as equal.
    return `This file is larger than the ${formatBytes(MAX_RESUME_BYTES)} limit.`;
  }
  return null;
}

/** 1536 -> "1.5 KB", 5242880 -> "5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Number(value.toFixed(1))} ${units[unit]}`;
}
