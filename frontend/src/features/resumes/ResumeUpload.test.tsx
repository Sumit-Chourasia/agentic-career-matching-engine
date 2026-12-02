/**
 * Resume upload and processing, through the real app (router, shell, dashboard, providers, API
 * client) with MSW as the backend (test/fakeBackend.tsx mirrors the real API's rules). These are
 * MOCKED-backend tests: they prove the frontend's behaviour, not the backend's or Gemini's.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { profileFixture, resumeFixture, skill } from "../../test/fixtures";
import { findActiveResume, renderDashboard, requested, section } from "../../test/fakeBackend";
import { TEST_API } from "../../test/server";
import { MAX_RESUME_BYTES } from "./uploadRules";

const B = "SessionB_switched_target_01";
const NEW_ID = "33333333-3333-4333-8333-333333333333";
const OLD = resumeFixture({ id: "22222222-2222-4222-8222-222222222222", filename: "old-cv.txt", created_at: "2026-10-01T08:00:00Z" });
const UPLOADED = resumeFixture({ id: NEW_ID, filename: "new-resume.pdf", created_at: "2026-11-30T12:00:00Z" });
const pdf = (name = "new-resume.pdf", bytes = 2048) => new File([new Uint8Array(bytes)], name, { type: "application/pdf" });

async function openUploadDialog(user = userEvent.setup()) {
  const actions = await screen.findByRole("list", { name: "Available actions" });
  await user.click(within(actions).getByRole("button", { name: /Upload a resume/ }));
  return screen.getByRole("dialog", { name: "Upload a resume" });
}

describe("choosing a file", () => {
  it("shows the chosen file's name and size, and can remove it before uploading", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [] } }));
    const dialog = await openUploadDialog();
    expect(dialog).toHaveTextContent("the original file is not stored");
    expect(within(dialog).getByRole("button", { name: /Upload resume/ })).toBeDisabled();

    await userEvent.upload(within(dialog).getByLabelText("Browse files"), pdf("cv.pdf", 1536));
    expect(within(dialog).getByText("cv.pdf")).toBeInTheDocument();
    expect(within(dialog).getByText("1.5 KB")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Upload resume/ })).toBeEnabled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Remove cv.pdf" }));
    expect(within(dialog).queryByText("cv.pdf")).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText("Browse files")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Upload resume/ })).toBeDisabled();
  });

  it("accepts a dropped file", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [] } }));
    const dialog = await openUploadDialog();
    fireEvent.drop(within(dialog).getByTestId("resume-dropzone"), { dataTransfer: { files: [pdf("dropped.pdf")] } });
    expect(await within(dialog).findByText("dropped.pdf")).toBeInTheDocument();
  });

  it("rejects an unsupported file type before any request", async () => {
    const user = userEvent.setup({ applyAccept: false }); // simulate a picker that ignores `accept`
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [] } }));
    const dialog = await openUploadDialog(user);

    await user.upload(within(dialog).getByLabelText("Browse files"), new File(["x"], "resume.docx"));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Only .pdf and .txt resumes are supported.");
    expect(within(dialog).getByLabelText("Browse files")).toHaveAccessibleDescription(/Only .pdf and .txt/);
    expect(within(dialog).getByRole("button", { name: /Upload resume/ })).toBeDisabled();
    expect(requested(log, "POST", "/upload")).toEqual([]);
  });

  it("rejects an oversized or empty file before any request", async () => {
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [] } }));
    const dialog = await openUploadDialog();
    const input = within(dialog).getByLabelText("Browse files");

    await userEvent.upload(input, pdf("huge.pdf", MAX_RESUME_BYTES + 1));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This file is larger than the 5 MB limit.");
    await userEvent.upload(input, pdf("empty.pdf", 0));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This file is empty.");
    expect(requested(log, "POST", "/upload")).toEqual([]);
  });
});

describe("uploading", () => {
  it("uploads once, shows the stored result, and refreshes the dashboard without extra processing calls", async () => {
    const { log, sentFiles, sessionA } = renderDashboard((A) => ({
      [A]: {
        resumes: [OLD],
        upload: UPLOADED,
        profiles: { [NEW_ID]: profileFixture(NEW_ID, { programming_languages: [skill("Go")] }) },
      },
    }));
    const dialog = await openUploadDialog();
    await userEvent.upload(within(dialog).getByLabelText("Browse files"), pdf());
    await userEvent.click(within(dialog).getByRole("button", { name: /Upload resume/ }));

    expect(await within(dialog).findByText("Uploaded new-resume.pdf")).toBeInTheDocument();
    const steps = within(dialog).getByRole("list", { name: "Processing steps" });
    expect(steps).toHaveTextContent("Profile extracted (AI)");
    expect(steps).toHaveTextContent("Ready for semantic search");
    expect(within(steps).queryByRole("button")).not.toBeInTheDocument(); // the result is a report

    // Exactly one upload, sent as multipart with the chosen file, under the session it started in.
    const uploads = requested(log, "POST", "/resumes/upload");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.session).toBe(sessionA);
    expect(String((uploads[0]?.body as { contentType: string }).contentType)).toMatch(/^multipart\/form-data; boundary=/);
    expect(sentFiles).toEqual([{ path: "/resumes/upload", field: "file", name: "new-resume.pdf", size: 2048 }]);
    // The backend already extracted and embedded: no follow-up processing requests.
    expect(requested(log, "POST", "/extract")).toEqual([]);
    expect(requested(log, "POST", "/embedding")).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    const resume = section("Your resume");
    expect(within(resume).getByText("Resumes uploaded").nextElementSibling).toHaveTextContent("2");
    expect(within(await findActiveResume()).getByTitle("new-resume.pdf")).toBeInTheDocument();
    expect(within(resume).getByRole("list", { name: "Your resumes" })).toHaveTextContent("old-cv.txt");
    expect(await within(section("Skills and experience")).findByText("Go")).toBeInTheDocument();
  });

  it("shows the backend's reason when a document is rejected, and keeps the file for another try", async () => {
    const { sessions, sessionA } = renderDashboard((A) => ({
      [A]: {
        resumes: [],
        upload: {
          status: 422,
          detail: {
            code: "ocr_required",
            message: "No selectable text was found in this PDF -- it looks scanned or image-based.",
          },
        },
      },
    }));
    const dialog = await openUploadDialog();
    await userEvent.upload(within(dialog).getByLabelText("Browse files"), pdf("scan.pdf"));
    await userEvent.click(within(dialog).getByRole("button", { name: /Upload resume/ }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Upload failed");
    expect(alert).toHaveTextContent("it looks scanned or image-based");
    expect(within(dialog).getByText("scan.pdf")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Try again/ })).toBeEnabled();
    expect(sessions[sessionA]?.resumes).toEqual([]);
  });

  it("reports a network failure", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [], upload: UPLOADED } }), [
      http.post(`${TEST_API}/resumes/upload`, () => HttpResponse.error()),
    ]);
    const dialog = await openUploadDialog();
    await userEvent.upload(within(dialog).getByLabelText("Browse files"), pdf());
    await userEvent.click(within(dialog).getByRole("button", { name: /Upload resume/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach the server");
  });

  it("prevents duplicate submissions while an upload is in progress", async () => {
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [], upload: UPLOADED, processingMs: 150 } }));
    const user = userEvent.setup();
    const dialog = await openUploadDialog(user);
    await user.upload(within(dialog).getByLabelText("Browse files"), pdf());
    await user.dblClick(within(dialog).getByRole("button", { name: /Upload resume/ }));

    expect(within(dialog).getByRole("status")).toHaveTextContent("Uploading and analysing new-resume.pdf…");
    expect(within(dialog).queryByRole("button", { name: /Upload resume/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/%/)).not.toBeInTheDocument(); // no invented percentage
    await user.keyboard("{Escape}"); // closing does not cancel or duplicate the upload
    const actions = within(section("Quick actions")).getByRole("list", { name: "Available actions" });
    expect(within(actions).getByRole("button", { name: /Upload a resume/ })).toBeDisabled();
    expect(within(section("Your resume")).getByRole("status")).toHaveTextContent("Uploading and analysing new-resume.pdf…");

    expect(within(await findActiveResume()).getByTitle("new-resume.pdf")).toBeInTheDocument();
    expect(requested(log, "POST", "/resumes/upload")).toHaveLength(1);
  });
});

describe("processing results and deliberate retries", () => {
  const failedExtraction = resumeFixture({
    id: NEW_ID,
    filename: "new-resume.pdf",
    extraction_status: "failed",
    extraction_error: "LLM request failed: 429 RESOURCE_EXHAUSTED",
    extraction_method: "llm",
    has_profile: false,
    embedding_status: "pending",
  });

  it("explains a failed extraction plainly, keeping the technical error under Details", async () => {
    renderDashboard((A) => ({ [A]: { resumes: [], upload: failedExtraction } }));
    const dialog = await openUploadDialog();
    await userEvent.upload(within(dialog).getByLabelText("Browse files"), pdf());
    await userEvent.click(within(dialog).getByRole("button", { name: /Upload resume/ }));

    const steps = await within(dialog).findByRole("list", { name: "Processing steps" });
    expect(steps).toHaveTextContent("Extraction failed");
    expect(steps).toHaveTextContent("The resume text is saved, so you can retry without uploading again.");
    expect(steps).toHaveTextContent("Created after the profile has been extracted."); // embedding waits
    expect(within(steps).getByText("LLM request failed: 429 RESOURCE_EXHAUSTED")).not.toBeVisible(); // collapsed
    expect(within(dialog).getByText(/retry the unfinished step from the dashboard/)).toBeInTheDocument();
  });

  it("retries extraction once on request and shows the new real status", async () => {
    const { log } = renderDashboard((A) => ({
      [A]: {
        resumes: [failedExtraction],
        extract: resumeFixture({ id: NEW_ID, filename: "new-resume.pdf" }),
        profiles: { [NEW_ID]: profileFixture(NEW_ID, { frameworks: [skill("FastAPI")] }) },
      },
    }));
    const resume = await findActiveResume();
    const retry = within(resume).getByRole("button", { name: "Retry extraction" });
    expect(within(section("Skills and experience")).getByText(/Profile extraction failed/)).toBeInTheDocument();
    expect(requested(log, "POST", "/extract")).toEqual([]); // never automatic

    await userEvent.click(retry);

    expect(await within(resume).findByText("Profile extracted (AI)")).toBeInTheDocument();
    expect(within(resume).queryByRole("button", { name: "Retry extraction" })).not.toBeInTheDocument();
    expect(await within(section("Skills and experience")).findByText("FastAPI")).toBeInTheDocument();
    expect(requested(log, "POST", "/extract")).toHaveLength(1);
    expect(requested(log, "POST", "/embedding")).toEqual([]); // /extract already re-embeds
  });

  it("says so when a retried extraction completes but fails again", async () => {
    renderDashboard((A) => ({
      [A]: { resumes: [failedExtraction], extract: { ...failedExtraction, extraction_error: "still unavailable" } },
    }));
    const resume = await findActiveResume();
    await userEvent.click(within(resume).getByRole("button", { name: "Retry extraction" }));
    expect(await within(resume).findByText("The retry finished, but extraction failed again.")).toBeInTheDocument();
    expect(within(resume).getByText("Extraction failed")).toBeInTheDocument();
  });

  it("handles embedding failure separately: retry embedding only, then show success", async () => {
    const embedFailed = resumeFixture({ embedding_status: "failed", embedding_error: "embedding API timeout" });
    const { log } = renderDashboard((A) => ({
      [A]: { resumes: [embedFailed], embed: resumeFixture(), profiles: { [embedFailed.id]: profileFixture(embedFailed.id) } },
    }));
    const resume = await findActiveResume();
    expect(within(resume).getByText("Embedding failed")).toBeInTheDocument();
    expect(within(resume).getByText("Profile extracted (AI)")).toBeInTheDocument();
    expect(within(resume).queryByRole("button", { name: "Retry extraction" })).not.toBeInTheDocument();

    await userEvent.click(within(resume).getByRole("button", { name: "Retry embedding" }));
    expect(await within(resume).findByText("Ready for semantic search")).toBeInTheDocument();
    expect(requested(log, "POST", "/embedding")).toHaveLength(1);
    expect(requested(log, "POST", "/extract")).toEqual([]);
  });

  it("shows an embedding retry error from the API", async () => {
    const embedFailed = resumeFixture({ embedding_status: "failed", embedding_error: "x" });
    renderDashboard((A) => ({
      [A]: {
        resumes: [embedFailed],
        embed: { status: 409, detail: "resume profile not available (extraction failed)" },
        profiles: { [embedFailed.id]: profileFixture(embedFailed.id) },
      },
    }));
    const resume = section("Your resume");
    await userEvent.click(await within(resume).findByRole("button", { name: "Retry embedding" }));
    const alert = await within(resume).findByRole("alert");
    expect(alert).toHaveTextContent("Embedding retry failed");
    expect(alert).toHaveTextContent("resume profile not available");
  });

  it("offers no retry when embedding is unavailable (no Gemini key), and says why", async () => {
    const unavailable = resumeFixture({
      embedding_status: "unavailable",
      embedding_error: "GEMINI_API_KEY not configured",
      extraction_method: "rule_based",
    });
    renderDashboard((A) => ({ [A]: { resumes: [unavailable], profiles: { [unavailable.id]: profileFixture(unavailable.id) } } }));
    const resume = await findActiveResume();
    expect(within(resume).getByText("Semantic search unavailable")).toBeInTheDocument();
    expect(within(resume).getByText(/Matching still works using keyword relevance/)).toBeInTheDocument();
    expect(within(resume).getByText(/rule-based parsing/)).toBeInTheDocument();
    expect(within(resume).queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    expect(within(resume).queryByText("GEMINI_API_KEY not configured")).not.toBeInTheDocument();
  });
});

describe("session safety", () => {
  it("an upload started in session A never appears in session B", async () => {
    const { log, sessionA, sessionStore, queryClient } = renderDashboard((A) => ({
      [A]: { resumes: [], upload: UPLOADED, processingMs: 200 },
      [B]: { resumes: [] },
    }));
    const user = userEvent.setup();
    const dialog = await openUploadDialog(user);
    await user.upload(within(dialog).getByLabelText("Browse files"), pdf());
    await user.click(within(dialog).getByRole("button", { name: /Upload resume/ }));
    await user.keyboard("{Escape}");
    expect(within(section("Your resume")).getByRole("status")).toHaveTextContent("Uploading and analysing");

    // Switch to session B through the real Session dialog while A's upload is in flight.
    await user.click(screen.getByRole("button", { name: "Session" }));
    await user.type(screen.getByLabelText("Continue an existing session"), B);
    await user.click(screen.getByRole("button", { name: "Switch" }));
    await user.keyboard("{Escape}");
    expect(sessionStore.get()).toBe(B);

    // WHILE A's upload is still running: B shows no trace of it and can upload on its own.
    const duringResume = section("Your resume");
    expect(await within(duringResume).findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(within(duringResume).queryByRole("status")).not.toBeInTheDocument(); // no A upload banner
    expect(within(duringResume).getByRole("button", { name: /Upload a resume/ })).toBeEnabled();

    await act(() => delay(350)); // well past A's 200 ms processing time
    await waitFor(() => expect(requested(log, "POST", "/resumes/upload")).toHaveLength(1));

    // AFTER A's upload finished: still nothing of A, and B's uploader starts fresh (no A result).
    const resume = section("Your resume");
    expect(within(resume).getByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(within(resume).queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/new-resume\.pdf/)).not.toBeInTheDocument();
    const dialogInB = await openUploadDialog(user);
    expect(within(dialogInB).queryByText(/Uploaded/)).not.toBeInTheDocument();
    expect(within(dialogInB).getByLabelText("Browse files")).toBeInTheDocument();

    expect(requested(log, "POST", "/resumes/upload")[0]?.session).toBe(sessionA);
    const lists = requested(log, "GET", "/resumes").filter((r) => r.path === "/resumes");
    const afterSwitch = lists.slice(lists.findIndex((r) => r.session === B));
    expect(afterSwitch.every((r) => r.session === B)).toBe(true); // A's success did not refetch A
    const cachedSessions = queryClient.getQueryCache().getAll().map((q) => q.queryKey[1]);
    expect(cachedSessions).not.toContain(sessionA);
  });
});
