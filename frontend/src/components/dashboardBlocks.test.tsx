import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { httpError } from "../api/errors";
import { ErrorBoundary } from "./ErrorBoundary";
import { ErrorState } from "./ui/ErrorState";
import { TagList } from "./ui/TagList";

describe("TagList", () => {
  it("renders a labelled list, capped with a +N more summary", () => {
    render(<TagList items={["a", "b", "c", "d"]} label="Skills" max={2} />);
    const list = screen.getByRole("list", { name: "Skills" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a", "b", "+2 more"]);
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(<TagList items={[]} label="Skills" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ErrorState 401", () => {
  it("replaces the header-level backend message with an action the user can take", () => {
    render(<ErrorState error={httpError(401, { detail: "missing or malformed X-Session-ID header" }, null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Open “Session” and start a new session");
    expect(screen.getByRole("alert")).not.toHaveTextContent("X-Session-ID");
  });
});

describe("ErrorBoundary", () => {
  function Bomb({ explode }: { explode: boolean }) {
    if (explode) throw new Error("render bug at chunk.js:1");
    return <p>Section content</p>;
  }

  function Harness() {
    const [explode, setExplode] = useState(true);
    return (
      <div>
        <button type="button" onClick={() => setExplode(false)}>
          Fix
        </button>
        <ErrorBoundary title="Could not show your matches">
          <Bomb explode={explode} />
        </ErrorBoundary>
        <p>Other section</p>
      </div>
    );
  }

  it("contains a render crash to its section, hides internals, and can retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); // React logs caught errors
    render(<Harness />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Could not show your matches");
    expect(alert).not.toHaveTextContent("chunk.js");
    expect(screen.getByText("Other section")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Fix" }));
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Section content")).toBeInTheDocument();
  });
});
