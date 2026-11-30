import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CancelledError } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { ApiError, httpError } from "../../api/errors";
import { Button } from "./Button";
import { Dialog, DialogContent, DialogTrigger } from "./Dialog";
import { ErrorState } from "./ErrorState";
import { Tooltip, TooltipProvider } from "./Tooltip";

describe("Dialog", () => {
  function Example({ description }: { description?: string }) {
    return (
      <Dialog>
        <DialogTrigger asChild>
          <Button>Open</Button>
        </DialogTrigger>
        <DialogContent title="Edit profile" description={description}>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    );
  }

  it("opens as a named, described modal and returns focus to the trigger on Escape", async () => {
    render(<Example description="Changes are saved to this session." />);
    const trigger = screen.getByRole("button", { name: "Open" });
    await userEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Edit profile" });
    expect(dialog).toHaveAccessibleDescription("Changes are saved to this session.");
    expect(dialog).toContainElement(document.activeElement as HTMLElement); // focus moved inside

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("has a labelled close button", async () => {
    render(<Example />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("does not point aria-describedby at a missing description", async () => {
    render(<Example />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog", { name: "Edit profile" })).not.toHaveAttribute("aria-describedby");
  });
});

describe("Tooltip", () => {
  it("appears on keyboard focus, describes its trigger and closes on Escape", async () => {
    render(
      <TooltipProvider>
        <Tooltip content="Copy the key to the clipboard">
          <Button aria-label="Copy">x</Button>
        </Tooltip>
      </TooltipProvider>,
    );
    await userEvent.tab();
    const trigger = screen.getByRole("button", { name: "Copy" });
    expect(trigger).toHaveFocus();
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Copy the key to the clipboard");
    expect(trigger).toHaveAccessibleDescription("Copy the key to the clipboard");

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });
});

describe("ErrorState", () => {
  it("shows the API message, the request reference and a working retry", async () => {
    const onRetry = vi.fn();
    render(<ErrorState error={httpError(500, { detail: "internal server error", request_id: "req-42" }, null)} onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Something went wrong");
    expect(alert).toHaveTextContent("The server hit an unexpected error.");
    expect(alert).toHaveTextContent("Reference: req-42");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("does not leak messages of unknown errors", () => {
    render(<ErrorState error={new Error("TypeError at chunk-abc.js:12")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something unexpected went wrong.");
    expect(screen.queryByText(/chunk-abc/)).not.toBeInTheDocument();
  });

  it("marks retry busy while retrying", () => {
    render(<ErrorState error={new ApiError({ kind: "network", message: "Could not reach the server" })} onRetry={() => {}} retrying />);
    expect(screen.getByRole("button", { name: "Retry" })).toHaveAttribute("aria-busy", "true");
  });

  it("renders nothing for a deliberate cancellation", () => {
    const { container, rerender } = render(<ErrorState error={new ApiError({ kind: "aborted", message: "x" })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ErrorState error={new CancelledError()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
