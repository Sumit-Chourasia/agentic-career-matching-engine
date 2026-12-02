// @vitest-environment node
import { describe, expect, it } from "vitest";

import { resumeFixture } from "../../test/fixtures";
import { explainEmbedding, explainExtraction } from "./processingExplanations";
import { formatBytes, MAX_RESUME_BYTES, validateResumeFile } from "./uploadRules";

describe("validateResumeFile (mirrors backend document_service rules)", () => {
  it("accepts .pdf and .txt in any letter case, up to the limit", () => {
    expect(validateResumeFile({ name: "cv.pdf", size: 10 })).toBeNull();
    expect(validateResumeFile({ name: "CV.TXT", size: 10 })).toBeNull();
    expect(validateResumeFile({ name: "cv.pdf", size: MAX_RESUME_BYTES })).toBeNull();
  });

  it("rejects other extensions, empty files and oversized files", () => {
    expect(validateResumeFile({ name: "cv.docx", size: 10 })).toMatch(/Only .pdf and .txt/);
    expect(validateResumeFile({ name: "cv", size: 10 })).toMatch(/Only .pdf and .txt/);
    expect(validateResumeFile({ name: "cv.pdf.exe", size: 10 })).toMatch(/Only .pdf and .txt/);
    expect(validateResumeFile({ name: "cv.pdf", size: 0 })).toBe("This file is empty.");
    expect(validateResumeFile({ name: "cv.pdf", size: MAX_RESUME_BYTES + 1 })).toBe("This file is larger than the 5 MB limit.");
  });

  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(MAX_RESUME_BYTES)).toBe("5 MB");
  });
});

describe("processing explanations offer a retry only where it can help", () => {
  it("extraction", () => {
    expect(explainExtraction(resumeFixture()).retry).toBeNull();
    expect(explainExtraction(resumeFixture({ extraction_status: "failed", has_profile: false })).retry).toBe("extraction");
    expect(explainExtraction(resumeFixture({ extraction_status: "pending", has_profile: false })).retry).toBe("extraction");
    expect(explainExtraction(resumeFixture({ extraction_status: "mystery" })).text).toContain("mystery");
  });

  it("embedding", () => {
    expect(explainEmbedding(resumeFixture()).retry).toBeNull();
    expect(explainEmbedding(resumeFixture({ embedding_status: "failed" })).retry).toBe("embedding");
    expect(explainEmbedding(resumeFixture({ embedding_status: "pending" })).retry).toBe("embedding"); // interrupted
    expect(explainEmbedding(resumeFixture({ embedding_status: "unavailable" })).retry).toBeNull(); // config, not transient
    // Without an extracted profile, embedding cannot run: fix extraction first.
    const noProfile = { extraction_status: "failed", has_profile: false } as const;
    expect(explainEmbedding(resumeFixture({ ...noProfile, embedding_status: "pending" })).retry).toBeNull();
    expect(explainEmbedding(resumeFixture({ ...noProfile, embedding_status: "failed" })).retry).toBeNull();
  });
});
