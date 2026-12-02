import type { ResumeOut } from "../../api/types";

/**
 * Plain-language explanation for each REAL backend state (models/resume.py):
 *   extraction_status: pending | succeeded | failed
 *   embedding_status:  pending | succeeded | failed | unavailable
 * There is no "extracting" state: the backend extracts inside the upload/extract request itself,
 * so "in progress" only exists in the browser, while that request is pending.
 *
 * `retry` says which deliberate action makes sense, if any. It is never taken automatically.
 */
export interface StepExplanation {
  text: string;
  retry: "extraction" | "embedding" | null;
}

export function explainExtraction(resume: ResumeOut): StepExplanation {
  switch (resume.extraction_status) {
    case "succeeded":
      return {
        text:
          resume.extraction_method === "rule_based"
            ? "Profile extracted with rule-based parsing (the server has no AI configured), which finds fewer details than AI extraction."
            : "Skills, experience and education were extracted from the resume text.",
        retry: null,
      };
    case "failed":
      return {
        text: "The profile could not be extracted. The resume text is saved, so you can retry without uploading again.",
        retry: "extraction",
      };
    case "pending":
      return {
        text: "The text is stored, but no profile has been extracted yet (processing was interrupted).",
        retry: "extraction",
      };
    default:
      return { text: `Unrecognised extraction state “${resume.extraction_status}”.`, retry: null };
  }
}

export function explainEmbedding(resume: ResumeOut): StepExplanation {
  const extracted = resume.extraction_status === "succeeded" && resume.has_profile;
  switch (resume.embedding_status) {
    case "succeeded":
      return { text: "Ready for semantic matching against job descriptions.", retry: null };
    case "unavailable":
      return {
        text: "The server has no Gemini API key, so semantic matching is off. Matching still works using keyword relevance.",
        retry: null, // retrying cannot help until the server is configured
      };
    case "failed":
      return extracted
        ? {
            text: "The semantic search vector could not be created. Matching still works using keyword relevance.",
            retry: "embedding",
          }
        : { text: "Not created, because there is no extracted profile.", retry: null };
    case "pending":
      return extracted
        ? { text: "Not created yet (processing was interrupted).", retry: "embedding" }
        : { text: "Created after the profile has been extracted.", retry: null };
    default:
      return { text: `Unrecognised embedding state “${resume.embedding_status}”.`, retry: null };
  }
}
