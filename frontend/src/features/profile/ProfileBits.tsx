import type { ReactNode } from "react";

/** "Nothing of this kind was extracted" -- an honest note, never a placeholder value. */
export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="text-sm text-fg-muted">{children}</p>;
}

/** A short multi-line text from the resume (role or project description), line breaks kept. */
export function ResumeText({ children }: { children: string }) {
  return <p className="mt-1.5 whitespace-pre-line text-sm text-fg-muted">{children}</p>;
}
