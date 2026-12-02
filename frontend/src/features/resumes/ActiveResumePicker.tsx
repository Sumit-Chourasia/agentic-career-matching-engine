import { useId } from "react";

import type { ResumeOut } from "../../api/types";
import { inputClasses } from "../../components/ui/Input";
import { cx } from "../../components/ui/cx";
import { formatDate } from "../../lib/format";

/** Native, labelled <select> for choosing the active resume (keyboard and screen reader friendly). */
export function ActiveResumePicker({
  resumes,
  activeId,
  onSelect,
  noResume,
}: {
  resumes: ResumeOut[];
  activeId: string;
  onSelect: (resumeId: string) => void;
  /** Adds a "no resume" choice (job search can run without one). */
  noResume?: { label: string; selected: boolean; onSelect: () => void };
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5 sm:items-end">
      <label htmlFor={id} className="text-xs font-medium text-fg-subtle">
        Resume
      </label>
      <select
        id={id}
        value={noResume?.selected ? "" : activeId}
        onChange={(e) => (e.target.value === "" ? noResume?.onSelect() : onSelect(e.target.value))}
        className={cx(inputClasses, "w-full pr-8 sm:w-72")}
      >
        {resumes.map((r, i) => (
          <option key={r.id} value={r.id}>
            {r.filename} · {formatDate(r.created_at)}
            {i === 0 ? " (newest)" : ""}
          </option>
        ))}
        {noResume && <option value="">{noResume.label}</option>}
      </select>
    </div>
  );
}
