import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Inbox } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { Badge } from "./Badge";
import { Button, buttonClasses } from "./Button";
import { Card, CardBody, CardHeader } from "./Card";
import { EmptyState } from "./EmptyState";
import { Field, Input } from "./Input";
import { Skeleton, SkeletonText } from "./Skeleton";

describe("Button", () => {
  it("is type=button by default so it never submits a form by accident", async () => {
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    render(
      <form onSubmit={(e) => onSubmit(e.nativeEvent)}>
        <Button>Plain</Button>
        <Button type="submit">Send</Button>
      </form>,
    );
    expect(screen.getByRole("button", { name: "Plain" })).toHaveAttribute("type", "button");
    await userEvent.click(screen.getByRole("button", { name: "Plain" }));
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("loading keeps the accessible name, disables the button and marks it busy", async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is not busy when idle, and disabled works on its own", () => {
    render(<Button disabled>Idle</Button>);
    const button = screen.getByRole("button", { name: "Idle" });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");
  });

  it("applies variant and size classes and keeps caller classes", () => {
    render(
      <Button variant="danger" size="sm" className="extra">
        Delete
      </Button>,
    );
    const cls = screen.getByRole("button", { name: "Delete" }).className;
    expect(cls).toContain("bg-danger-600");
    expect(cls).toContain("h-8");
    expect(cls).toContain("extra");
    expect(buttonClasses({ variant: "secondary" })).toContain("border-line-strong");
  });
});

describe("Field + Input", () => {
  it("links label, hint and error to the control", () => {
    render(
      <Field label="Desired title" hint="As it appears on job posts" error="Required">
        {(control) => <Input {...control} />}
      </Field>,
    );
    const input = screen.getByLabelText("Desired title");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("As it appears on job posts Required");
    expect(screen.getByRole("alert")).toHaveTextContent("Required");
  });

  it("is valid and undescribed without hint or error", () => {
    render(<Field label="City">{(control) => <Input {...control} />}</Field>);
    const input = screen.getByLabelText("City");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("display components", () => {
  it("Badge renders its text with the tone's classes", () => {
    render(<Badge tone="ai">AI generated</Badge>);
    expect(screen.getByText("AI generated").className).toContain("bg-ai-50");
  });

  it("Card can be a labelled region with a heading at the right level", () => {
    render(
      <Card as="section" aria-label="Profile">
        <CardHeader title="Profile" headingLevel="h3" description="From your resume" actions={<Button>Edit</Button>} />
        <CardBody>Body</CardBody>
      </Card>,
    );
    expect(screen.getByRole("region", { name: "Profile" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Profile" })).toBeInTheDocument();
    expect(screen.getByText("From your resume")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("Skeletons are hidden from assistive technology", () => {
    const { container } = render(
      <div>
        <Skeleton className="h-4" />
        <SkeletonText lines={3} />
      </div>,
    );
    const hidden = container.querySelectorAll('[aria-hidden="true"]');
    expect(hidden.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("EmptyState shows title, description and the next step at the chosen heading level", () => {
    render(
      <EmptyState
        icon={Inbox}
        headingLevel="h3"
        title="No resumes yet"
        description="Upload one to get matched."
        action={<Button>Upload resume</Button>}
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "No resumes yet" })).toBeInTheDocument();
    expect(screen.getByText("Upload one to get matched.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload resume" })).toBeInTheDocument();
  });
});
