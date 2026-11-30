import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { Button } from "./Button";
import { cx } from "./cx";

/** Radix Dialog parts re-exported so features import dialogs from one place. */
export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

const panels = {
  center:
    "fixed left-1/2 top-1/2 max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),var(--dialog-width))] -translate-x-1/2 -translate-y-1/2 " +
    "overflow-y-auto rounded-overlay p-6 animate-pop-in",
  left: "fixed inset-y-0 left-0 flex w-[min(85vw,20rem)] flex-col overflow-y-auto p-5 animate-slide-in-left",
} as const;

const widths = { sm: "24rem", md: "30rem", lg: "40rem" } as const;

interface DialogContentProps {
  /** Accessible name; always required. Use `hideTitle` only when the content makes it obvious visually. */
  title: ReactNode;
  hideTitle?: boolean;
  description?: ReactNode;
  /** "center" for modal dialogs, "left" for a navigation drawer. */
  side?: keyof typeof panels;
  size?: keyof typeof widths;
  className?: string;
  children?: ReactNode;
}

/**
 * Modal surface with overlay, focus trap, Escape/overlay dismissal and focus return (all from
 * Radix), a labelled close button, and an optional description wired to aria-describedby.
 */
export function DialogContent({
  title,
  hideTitle = false,
  description,
  side = "center",
  size = "md",
  className,
  children,
}: DialogContentProps) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-40 bg-ink-950/45 backdrop-blur-[2px] animate-fade-in" />
      <RadixDialog.Content
        // Without a description Radix must not point aria-describedby at a missing element.
        {...(description ? {} : { "aria-describedby": undefined })}
        style={{ "--dialog-width": widths[size] } as CSSProperties}
        className={cx("z-50 bg-surface shadow-overlay focus:outline-none", panels[side], className)}
      >
        <div className="flex items-start justify-between gap-4">
          <RadixDialog.Title
            className={cx("text-lg font-semibold tracking-tight text-fg", hideTitle && "sr-only")}
          >
            {title}
          </RadixDialog.Title>
          <RadixDialog.Close asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close" className="-mr-2 -mt-1">
              <X aria-hidden="true" />
            </Button>
          </RadixDialog.Close>
        </div>
        {description && (
          <RadixDialog.Description className="mt-2 text-sm text-fg-muted">{description}</RadixDialog.Description>
        )}
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
