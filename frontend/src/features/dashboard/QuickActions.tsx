import { Activity, ArrowRight, Compass, MessageSquare, Sparkles, Target, Upload, type LucideIcon } from "lucide-react";
import { Link } from "react-router";

import { Badge } from "../../components/ui/Badge";

interface Action {
  label: string;
  description: string;
  icon: LucideIcon;
}

/** Actions that work today: in-page links to dashboard sections (upload is a button, below). */
const AVAILABLE: (Action & { href: string })[] = [
  { label: "Review job matches", description: "Your best-fitting jobs", icon: Target, href: "#matches" },
  { label: "Check system status", description: "Backend, database and AI", icon: Activity, href: "#system-status" },
];

/**
 * Features that do not exist yet. They are listed so users know what is coming, but are NOT
 * links or buttons: an action that leads nowhere would be a fake feature.
 */
const UPCOMING: (Action & { when: string })[] = [
  { label: "Career assistant", description: "Chat about your job search", icon: MessageSquare, when: "Next" },
];

const rowClasses = "group -mx-2 flex w-full items-center gap-3 rounded-control px-2 py-2 text-left transition-colors";

function ActionBody({ label, description, icon: Icon }: Action) {
  return (
    <>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-brand-50 text-brand-600">
        <Icon className="size-4.5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-fg">{label}</span>
        <span className="block text-xs text-fg-muted">{description}</span>
      </span>
    </>
  );
}

export function QuickActions({ onUpload, uploading }: { onUpload: () => void; uploading: boolean }) {
  return (
    <div className="space-y-4">
      <ul className="space-y-1" aria-label="Available actions">
        <li>
          <button
            type="button"
            onClick={onUpload}
            disabled={uploading}
            className={`${rowClasses} hover:bg-ink-50 disabled:cursor-progress disabled:opacity-60`}
          >
            <ActionBody
              label="Upload a resume"
              description={uploading ? "An upload is in progress" : "PDF or TXT, processed into a profile"}
              icon={Upload}
            />
          </button>
        </li>
        <li>
          <Link to="/jobs" className={`${rowClasses} hover:bg-ink-50`}>
            <ActionBody label="Discover jobs" description="Search and filter all listings" icon={Compass} />
            <ArrowRight className="size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        </li>
        {AVAILABLE.map(({ label, description, icon, href }) => (
          <li key={label}>
            <a href={href} className={`${rowClasses} hover:bg-ink-50`}>
              <ActionBody label={label} description={description} icon={icon} />
              <ArrowRight className="size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>

      <div>
        <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-fg-subtle">
          <Sparkles className="size-3.5" aria-hidden="true" /> Coming soon
        </p>
        <ul className="space-y-1" aria-label="Upcoming features">
          {UPCOMING.map(({ label, description, icon: Icon, when }) => (
            <li key={label} className="-mx-2 flex items-center gap-3 px-2 py-2">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-surface-muted text-fg-subtle">
                <Icon className="size-4.5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-fg-muted">{label}</span>
                <span className="block text-xs text-fg-subtle">{description}</span>
              </span>
              <Badge tone="neutral">{when}</Badge>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
