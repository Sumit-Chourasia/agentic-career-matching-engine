import { AlertTriangle, CheckCircle2, Clock, XCircle } from "lucide-react";
import type { ReactNode } from "react";

import type { ResumeOut } from "../../api/types";
import { Badge, type BadgeTone } from "../../components/ui/Badge";

interface StatusView {
  tone: BadgeTone;
  icon: ReactNode;
  label: string;
}

const icon = {
  ok: <CheckCircle2 aria-hidden="true" />,
  pending: <Clock aria-hidden="true" />,
  failed: <XCircle aria-hidden="true" />,
  warn: <AlertTriangle aria-hidden="true" />,
};

/** Backend values: pending | succeeded | failed (models/resume.py EXTRACTION_STATUSES). */
export function extractionView(resume: ResumeOut): StatusView {
  switch (resume.extraction_status) {
    case "succeeded": {
      const how = resume.extraction_method === "llm" ? " (AI)" : resume.extraction_method === "rule_based" ? " (rule-based)" : "";
      return { tone: "success", icon: icon.ok, label: `Profile extracted${how}` };
    }
    case "pending":
      return { tone: "neutral", icon: icon.pending, label: "Extraction pending" };
    case "failed":
      return { tone: "danger", icon: icon.failed, label: "Extraction failed" };
    default: // a value this UI does not know yet: show it as-is rather than guess
      return { tone: "neutral", icon: icon.pending, label: `Extraction: ${resume.extraction_status}` };
  }
}

/** Backend values: pending | succeeded | failed | unavailable (models/resume.py EMBEDDING_STATUSES). */
export function embeddingView(resume: ResumeOut): StatusView {
  switch (resume.embedding_status) {
    case "succeeded":
      return { tone: "success", icon: icon.ok, label: "Ready for semantic search" };
    case "pending":
      return { tone: "neutral", icon: icon.pending, label: "Embedding pending" };
    case "failed":
      return { tone: "danger", icon: icon.failed, label: "Embedding failed" };
    case "unavailable":
      return { tone: "warning", icon: icon.warn, label: "Semantic search unavailable" };
    default:
      return { tone: "neutral", icon: icon.pending, label: `Embedding: ${resume.embedding_status}` };
  }
}

export function StatusBadge({ view }: { view: StatusView }) {
  return (
    <Badge tone={view.tone}>
      {view.icon}
      {view.label}
    </Badge>
  );
}
