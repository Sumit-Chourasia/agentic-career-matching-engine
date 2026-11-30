import * as RadixTooltip from "@radix-ui/react-tooltip";
import type { ReactElement, ReactNode } from "react";

/** Mounted once in AppProviders. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RadixTooltip.Provider delayDuration={300} skipDelayDuration={200}>
      {children}
    </RadixTooltip.Provider>
  );
}

interface TooltipProps {
  content: ReactNode;
  /** One focusable element (e.g. a Button); it becomes the trigger and gets aria-describedby. */
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
}

/**
 * Supplementary hint on hover AND keyboard focus (Escape dismisses). Never put essential
 * information only in a tooltip: touch devices cannot reveal it. An icon-only trigger still
 * needs its own aria-label; the tooltip is a description, not the name.
 */
export function Tooltip({ content, children, side = "top" }: TooltipProps) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 max-w-xs rounded-md bg-ink-900 px-2.5 py-1.5 text-xs font-medium text-white shadow-raised animate-fade-in"
        >
          {content}
          <RadixTooltip.Arrow className="fill-ink-900" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
