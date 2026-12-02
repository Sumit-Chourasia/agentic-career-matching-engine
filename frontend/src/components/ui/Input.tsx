import { type ComponentPropsWithRef, type ReactNode, useId } from "react";

import { cx } from "./cx";

export const inputClasses =
  "block h-10 w-full min-w-0 rounded-control border border-line-strong bg-surface px-3 text-sm text-fg shadow-card " +
  "placeholder:text-fg-subtle transition-[border-color,box-shadow] duration-150 " +
  "hover:border-ink-400 focus-visible:border-brand-500 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-500/25 " +
  "disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-70 " +
  "aria-invalid:border-danger-600 aria-invalid:focus-visible:ring-danger-600/20";

export function Input({ className, ...props }: ComponentPropsWithRef<"input">) {
  return <input className={cx(inputClasses, className)} {...props} />;
}

export function Select({ className, ...props }: ComponentPropsWithRef<"select">) {
  return <select className={cx(inputClasses, "pr-8", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentPropsWithRef<"textarea">) {
  return <textarea className={cx(inputClasses, "h-auto min-h-40 py-2 leading-relaxed", className)} {...props} />;
}

interface FieldProps {
  label: ReactNode;
  /** Help text under the control, linked with aria-describedby. */
  hint?: ReactNode;
  /** Error message. Marks the control aria-invalid and is announced (role="alert"). */
  error?: ReactNode;
  className?: string;
  /** Renders the control with the ids/aria wiring it needs. */
  children: (control: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": true | undefined;
  }) => ReactNode;
}

/**
 * Label + control + hint + error with the accessibility wiring done once:
 *   <Field label="Email" error={err}>{(p) => <Input {...p} type="email" />}</Field>
 */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : null;
  const errorId = error ? `${id}-error` : null;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint && (
        <p id={hintId ?? undefined} className="text-xs text-fg-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId ?? undefined} role="alert" className="text-xs font-medium text-danger-700">
          {error}
        </p>
      )}
    </div>
  );
}
