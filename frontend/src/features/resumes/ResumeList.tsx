import { Trash2 } from "lucide-react";

import type { ResumeOut } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { cx } from "../../components/ui/cx";
import { formatDate } from "../../lib/format";
import { embeddingView, extractionView, StatusBadge } from "./ResumeStatus";

interface ResumeListProps {
  resumes: ResumeOut[];
  activeId: string;
  onSelect: (resume: ResumeOut) => void;
  onDelete: (resume: ResumeOut) => void;
  /** Disables actions while a delete is in flight. */
  busy?: boolean;
}

/** Every resume of this session (newest first): choose the active one, or delete one. */
export function ResumeList({ resumes, activeId, onSelect, onDelete, busy = false }: ResumeListProps) {
  return (
    <ul aria-label="Your resumes" className="divide-y divide-line rounded-control border border-line">
      {resumes.map((r) => {
        const active = r.id === activeId;
        return (
          <li
            key={r.id}
            aria-current={active ? "true" : undefined}
            className={cx("flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between", active && "bg-brand-50/60")}
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-fg" title={r.filename}>
                {r.filename}
              </p>
              <p className="text-xs text-fg-subtle">Uploaded {formatDate(r.created_at)}</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <StatusBadge view={extractionView(r)} />
                <StatusBadge view={embeddingView(r)} />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {active ? (
                <Badge tone="brand">Active</Badge>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => onSelect(r)} disabled={busy} aria-label={`Select ${r.filename}`}>
                  Select
                </Button>
              )}
              <Button
                variant="danger-ghost"
                size="icon-sm"
                onClick={() => onDelete(r)}
                disabled={busy}
                aria-label={`Delete ${r.filename}`}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
