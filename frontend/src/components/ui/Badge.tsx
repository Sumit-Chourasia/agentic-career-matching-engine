import type { ComponentPropsWithRef } from "react";

import { cx } from "./cx";

export type BadgeTone = "neutral" | "brand" | "ai" | "success" | "warning" | "danger";

const tones: Record<BadgeTone, string> = {
  neutral: "border-line bg-surface-muted text-ink-700",
  brand: "border-brand-200 bg-brand-50 text-brand-700",
  ai: "border-ai-200 bg-ai-50 text-ai-800",
  success: "border-success-200 bg-success-50 text-success-700",
  warning: "border-warning-200 bg-warning-50 text-warning-700",
  danger: "border-danger-200 bg-danger-50 text-danger-700",
};

export interface BadgeProps extends ComponentPropsWithRef<"span"> {
  tone?: BadgeTone;
}

/** Compact status/label pill. Tone is never the only signal: always pair it with text. */
export function Badge({ tone = "neutral", className, ...props }: BadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium [&_svg]:size-3.5 [&_svg]:shrink-0",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
