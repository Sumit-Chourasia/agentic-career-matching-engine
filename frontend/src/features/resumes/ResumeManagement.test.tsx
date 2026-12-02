/**
 * Multi-resume management: choosing the active resume and deleting resumes, through the real app
 * (router, shell, pages, providers, API client) with MSW as the backend (test/fakeBackend.tsx).
 * Mocked-backend tests: they prove the frontend's behaviour with the documented API shapes.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { describe, expect, it } from "vitest";

import type { ProfileResponse, ResumeOut } from "../../api/types";
import { findActiveResume, renderDashboard, requested, section } from "../../test/fakeBackend";
import { jobFixture, matchResponseFixture, matchResultFixture, profileFixture, resumeFixture, skill } from "../../test/fixtures";

const B = "SessionB_switched_target_01";
const BACKEND = resumeFixture({ id: "aaaaaaaa-0000-4000-8000-000000000001", filename: "backend-cv.pdf", created_at: "2026-11-25T10:00:00Z" });
const DATA = resumeFixture({ id: "aaaaaaaa-0000-4000-8000-000000000002", filename: "data-cv.pdf", created_at: "2026-10-02T10:00:00Z" });
const B_RESUME = resumeFixture({ id: "bbbbbbbb-0000-4000-8000-000000000001", filename: "b-session-cv.pdf" });

function profileFor(resume: ResumeOut, summary: string, skillName: string): ProfileResponse {
  return profileFixture(resume.id, { career_summary: summary, programming_languages: [skill(skillName)] });
}

/** Session A with two resumes, each with its own profile and saved matches. */
function twoResumes(extra: Record<string, unknown> = {}) {
  return (A: string) => ({
    [A]: {
      resumes: [BACKEND, DATA],
      profiles: {
        [BACKEND.id]: profileFor(BACKEND, "Backend-focused profile.", "Go"),
        [DATA.id]: profileFor(DATA, "Data-focused profile.", "Spark"),
      },
      matches: {
        [BACKEND.id]: matchResponseFixture(BACKEND.id, { results: [matchResultFixture({ job: jobFixture({ id: 1, title: "Platform Engineer" }) })] }),
        [DATA.id]: matchResponseFixture(DATA.id, { results: [matchResultFixture({ job: jobFixture({ id: 2, title: "Data Engineer" }) })] }),
      },
      ...extra,
    },
  });
}

const resumeList = () => within(section("Your resume")).getByRole("list", { name: "Your resumes" });
/** While a modal is open, the page behind it is aria-hidden: wait for it to close before querying the page. */
const dialogClosed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const row = (filename: string) => within(resumeList()).getByText(filename).closest("li") as HTMLElement;

describe("choosing the active resume", () => {
  it("defaults to the newest, and switching updates the resume details, matches and skills", async () => {
    const { log, sessionA } = renderDashboard(twoResumes());
    expect(within(await findActiveResume()).getByText("backend-cv.pdf")).toBeInTheDocument();
    expect(await within(section("Job matches")).findByRole("heading", { name: "Platform Engineer" })).toBeInTheDocument();
    expect(await within(section("Skills and experience")).findByText("Go")).toBeInTheDocument();
    expect(row("backend-cv.pdf")).toHaveAttribute("aria-current", "true");

    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));

    const active = await findActiveResume();
    expect(active).toHaveTextContent("data-cv.pdf(an older upload)");
    expect(row("data-cv.pdf")).toHaveAttribute("aria-current", "true");
    expect(row("backend-cv.pdf")).not.toHaveAttribute("aria-current");
    expect(await within(section("Job matches")).findByRole("heading", { name: "Data Engineer" })).toBeInTheDocument();
    expect(within(section("Job matches")).queryByRole("heading", { name: "Platform Engineer" })).not.toBeInTheDocument();
    expect(await within(section("Skills and experience")).findByText("Spark")).toBeInTheDocument();
    expect(within(section("Skills and experience")).queryByText("Go")).not.toBeInTheDocument();
    // Requests for the selected resume, under this session.
    expect(requested(log, "GET", `/resumes/${DATA.id}/profile`).map((r) => r.session)).toEqual([sessionA]);
    expect(requested(log, "GET", `/resumes/${DATA.id}/matches`).map((r) => r.session)).toEqual([sessionA]);
  });

  it("carries the selection to /profile, where it can be changed too", async () => {
    renderDashboard(twoResumes());
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Profile" }));

    expect(await screen.findByText("Data-focused profile.")).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: "Resume" });
    expect(picker).toHaveValue(DATA.id);
    expect(screen.getByText("Everything extracted from data-cv.pdf, with the evidence behind each skill.")).toBeInTheDocument();

    await userEvent.selectOptions(picker, BACKEND.id);
    expect(await screen.findByText("Backend-focused profile.")).toBeInTheDocument();
    expect(screen.queryByText("Data-focused profile.")).not.toBeInTheDocument();

    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Dashboard" }));
    expect(within(await findActiveResume()).getByText("backend-cv.pdf")).toBeInTheDocument();
  });

  it("makes a newly uploaded resume active, even after an older one was selected", async () => {
    const uploaded = resumeFixture({ id: "aaaaaaaa-0000-4000-8000-000000000003", filename: "fresh-cv.pdf", created_at: "2026-11-30T10:00:00Z" });
    renderDashboard(twoResumes({ upload: uploaded }));
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));

    await userEvent.click(within(section("Quick actions")).getByRole("button", { name: /Upload a resume/ }));
    const dialog = screen.getByRole("dialog", { name: "Upload a resume" });
    await userEvent.upload(within(dialog).getByLabelText("Browse files"), new File([new Uint8Array(100)], "fresh-cv.pdf"));
    await userEvent.click(within(dialog).getByRole("button", { name: /Upload resume/ }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Done" }));

    expect(within(await findActiveResume()).getByText("fresh-cv.pdf")).toBeInTheDocument();
    expect(within(resumeList()).getAllByRole("listitem")).toHaveLength(3);
    expect(within(section("Your resume")).getByText("Resumes uploaded").nextElementSibling).toHaveTextContent("3");
  });
});

describe("deleting resumes", () => {
  it("cancel leaves everything as it was", async () => {
    const { log } = renderDashboard(twoResumes());
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    expect(requested(log, "DELETE", "/resumes/")).toEqual([]);
    expect(within(resumeList()).getAllByRole("listitem")).toHaveLength(2);
  });

  it("deletes a non-active resume after confirmation, explaining exactly what is removed", async () => {
    const { log, sessionA, queryClient } = renderDashboard(twoResumes());
    await findActiveResume();
    // Visit the data resume first so its profile/matches are cached, then return to the newest.
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));
    await within(section("Skills and experience")).findByText("Spark");
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select backend-cv.pdf" }));
    await within(section("Skills and experience")).findByText("Go");

    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    expect(dialog).toHaveAccessibleDescription("“data-cv.pdf” will be permanently deleted, together with:");
    expect(dialog).toHaveTextContent("the stored resume text");
    expect(dialog).toHaveTextContent("the extracted profile");
    expect(dialog).toHaveTextContent("the semantic search embedding");
    expect(dialog).toHaveTextContent("all saved job matches for this resume");
    expect(dialog).toHaveTextContent("Career assistant conversations are kept, but will no longer be linked");
    expect(dialog).not.toHaveTextContent("active resume");

    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await dialogClosed();
    expect(await within(section("Your resume")).findByText("Deleted data-cv.pdf.")).toBeInTheDocument();
    expect(within(resumeList()).getAllByRole("listitem")).toHaveLength(1);
    expect(within(await findActiveResume()).getByText("backend-cv.pdf")).toBeInTheDocument();
    expect(requested(log, "DELETE", "/resumes/")).toEqual([{ method: "DELETE", path: `/resumes/${DATA.id}`, session: sessionA }]);
    // The deleted resume's cached profile and matches are gone.
    const cachedIds = queryClient.getQueryCache().getAll().map((q) => q.queryKey[3]);
    expect(cachedIds).not.toContain(DATA.id);
  });

  it("deleting the active resume falls back to the newest remaining one", async () => {
    renderDashboard(twoResumes());
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));
    await within(section("Skills and experience")).findByText("Spark");

    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    expect(dialog).toHaveTextContent("It is the active resume: the dashboard and profile will switch to your newest remaining resume.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await dialogClosed();
    expect(within(await findActiveResume()).getByText("backend-cv.pdf")).toBeInTheDocument();
    expect(await within(section("Skills and experience")).findByText("Go")).toBeInTheDocument();
    expect(within(section("Skills and experience")).queryByText("Spark")).not.toBeInTheDocument();
  });

  it("deleting the last resume returns to the empty state", async () => {
    const { log } = renderDashboard((A) => ({ [A]: { resumes: [BACKEND], profiles: { [BACKEND.id]: profileFor(BACKEND, "x", "Go") } } }));
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete backend-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    expect(dialog).toHaveTextContent("It is your only resume");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await dialogClosed();
    const resume = section("Your resume");
    expect(await within(resume).findByRole("heading", { name: "No resume yet" })).toBeInTheDocument();
    expect(within(resume).getByRole("status")).toHaveTextContent("Deleted backend-cv.pdf.");
    expect(within(section("Job matches")).getByText(/appear here once a resume is uploaded/)).toBeInTheDocument();
    expect(requested(log, "DELETE", "/resumes/")).toHaveLength(1);
  });

  it("shows an API failure in the dialog and keeps the resume", async () => {
    renderDashboard(twoResumes({ deleteError: { status: 500, detail: "internal server error" } }));
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Could not delete the resume");
    expect(alert).toHaveTextContent("The server hit an unexpected error.");
    expect(within(dialog).getByRole("button", { name: "Delete permanently" })).toBeEnabled(); // can try again
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(resumeList()).getAllByRole("listitem")).toHaveLength(2);
  });

  it("treats a 404 as already deleted and refreshes the list", async () => {
    const { sessions, sessionA } = renderDashboard(twoResumes());
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    // Deleted elsewhere (e.g. another tab) before this confirmation.
    const a = sessions[sessionA];
    if (a) a.resumes = a.resumes.filter((r) => r.id !== DATA.id);
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This resume no longer exists");
    expect(alert).toHaveTextContent("It was already deleted.");
    expect(within(dialog).queryByRole("button", { name: "Delete permanently" })).not.toBeInTheDocument();
    // The dialog stays open (with the explanation), so the refreshed list behind it is aria-hidden.
    const hiddenList = () => screen.getByRole("list", { name: "Your resumes", hidden: true });
    await waitFor(() => expect(within(hiddenList()).getAllByRole("listitem", { hidden: true })).toHaveLength(1));
  });

  it("prevents duplicate submissions and cannot be dismissed while the delete is running", async () => {
    const { log } = renderDashboard(twoResumes({ processingMs: 150 }));
    const user = userEvent.setup();
    await findActiveResume();
    await user.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this resume?" });
    await user.dblClick(within(dialog).getByRole("button", { name: "Delete permanently" }));

    const busy = within(dialog).getByRole("button", { name: "Deleting…" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Delete this resume?" })).toBeInTheDocument(); // still open

    await dialogClosed();
    expect(within(section("Your resume")).getByText("Deleted data-cv.pdf.")).toBeInTheDocument();
    expect(requested(log, "DELETE", "/resumes/")).toHaveLength(1);
  });
});

describe("session safety", () => {
  async function switchSessionTo(key: string, opts: { bypassModal?: boolean } = {}) {
    // A running delete keeps its modal open, which blocks pointer input elsewhere; fireEvent
    // bypasses that to simulate a switch the UI itself does not offer at that moment.
    const click = (el: HTMLElement) => (opts.bypassModal ? Promise.resolve(fireEvent.click(el)) : userEvent.click(el));
    await click(screen.getByRole("button", { name: "Session", hidden: Boolean(opts.bypassModal) }));
    const input = await screen.findByLabelText("Continue an existing session");
    fireEvent.change(input, { target: { value: key } });
    await click(screen.getByRole("button", { name: "Switch" }));
  }

  it("a selection made in one session is never applied in another", async () => {
    const { log, sessionA, sessionStore } = renderDashboard((A) => ({
      ...twoResumes()(A),
      [B]: { resumes: [B_RESUME], profiles: { [B_RESUME.id]: profileFor(B_RESUME, "Session B profile.", "Rust") } },
    }));
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Select data-cv.pdf" }));
    await within(section("Skills and experience")).findByText("Spark");

    await switchSessionTo(B);
    await userEvent.keyboard("{Escape}");
    expect(sessionStore.get()).toBe(B);
    expect(within(await findActiveResume()).getByText("b-session-cv.pdf")).toBeInTheDocument();
    expect(await within(section("Skills and experience")).findByText("Rust")).toBeInTheDocument();
    // Session B never asked for any of session A's resume ids.
    const bRequests = log.filter((r) => r.session === B);
    expect(bRequests.some((r) => r.path.includes(DATA.id) || r.path.includes(BACKEND.id))).toBe(false);

    // Back in A, the earlier selection was reset: the newest resume is active again.
    await switchSessionTo(sessionA);
    await userEvent.keyboard("{Escape}");
    expect(within(await findActiveResume()).getByText("backend-cv.pdf")).toBeInTheDocument();
  });

  it("a delete still running when the session switches never touches the new session", async () => {
    const { log, sessionA, sessions, sessionStore, queryClient } = renderDashboard((A) => ({
      ...twoResumes({ processingMs: 200 })(A),
      [B]: { resumes: [B_RESUME] },
    }));
    await findActiveResume();
    await userEvent.click(within(resumeList()).getByRole("button", { name: "Delete data-cv.pdf" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Delete this resume?" })).getByRole("button", { name: "Delete permanently" }));

    await switchSessionTo(B, { bypassModal: true });
    expect(sessionStore.get()).toBe(B);
    await act(() => delay(350)); // past A's 200 ms delete
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(within(await findActiveResume()).getByText("b-session-cv.pdf")).toBeInTheDocument();
    expect(screen.queryByText(/Deleted data-cv\.pdf/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Delete this resume?" })).not.toBeInTheDocument();
    // The delete itself happened in A (the server accepted it) ...
    expect(requested(log, "DELETE", "/resumes/")).toEqual([{ method: "DELETE", path: `/resumes/${DATA.id}`, session: sessionA }]);
    expect(sessions[sessionA]?.resumes.map((r) => r.id)).toEqual([BACKEND.id]);
    // ... but its callbacks did not run in B: no A refetch, no A cache entries.
    const lists = requested(log, "GET", "/resumes").filter((r) => r.path === "/resumes");
    expect(lists.slice(lists.findIndex((r) => r.session === B)).every((r) => r.session === B)).toBe(true);
    expect(queryClient.getQueryCache().getAll().map((q) => q.queryKey[1])).not.toContain(sessionA);
  });
});
