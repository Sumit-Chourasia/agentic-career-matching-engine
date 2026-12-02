import type { SignalOut } from "../../api/types";
import { Badge, type BadgeTone } from "../../components/ui/Badge";

const SIGNALS: [key: string, label: string][] = [
  ["skills", "Skill overlap"],
  ["semantic", "Semantic relevance"],
  ["experience", "Experience"],
  ["recency", "Recency"],
  ["salary", "Salary"],
];

const STATUS: Record<SignalOut["status"], { label: string; tone: BadgeTone; note: string | null }> = {
  available: { label: "Scored", tone: "success", note: null },
  unknown: {
    label: "Unknown",
    tone: "warning",
    note: "The job does not say, so a neutral value was counted instead of a score.",
  },
  unavailable: {
    label: "Not available",
    tone: "neutral",
    note: "Left out of the total. The other weights were scaled up to make up for it.",
  },
};

const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-fg-subtle">{label}</dt>
      <dd className="text-sm font-medium tabular-nums text-fg">{value}</dd>
    </div>
  );
}

/**
 * The five signals exactly as the backend scored them. A signal that was not scored never shows
 * a score of 0: "unknown" shows the neutral points it really added, "unavailable" adds nothing.
 */
export function ScoreBreakdown({ components }: { components: Record<string, SignalOut> }) {
  return (
    <ul aria-label="Score breakdown" className="grid gap-3 sm:grid-cols-2">
      {SIGNALS.map(([key, label]) => {
        const signal = components[key];
        if (!signal) return null;
        const status = STATUS[signal.status];
        const left = signal.status === "unavailable";
        return (
          <li key={key} className="rounded-control border border-line p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-fg">{label}</h3>
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            <dl className="mt-2 grid grid-cols-3 gap-2">
              <Fact
                label="Score"
                value={signal.status === "available" && signal.score !== null ? `${oneDecimal(signal.score)}/100` : "—"}
              />
              <Fact label="Weight" value={left ? "Not counted" : `${oneDecimal(signal.weight * 100)}%`} />
              <Fact label="Points added" value={left ? "—" : oneDecimal(signal.contribution)} />
            </dl>
            <p className="mt-2 text-xs text-fg-muted">{signal.detail}</p>
            {status.note && <p className="mt-1 text-xs text-fg-subtle">{status.note}</p>}
          </li>
        );
      })}
    </ul>
  );
}
