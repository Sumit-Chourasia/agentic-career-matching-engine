import type { CandidateProfile, Position } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { TagList } from "../../components/ui/TagList";
import { formatPeriod, joinDefined } from "../../lib/format";
import { cleanList, EMPLOYMENT_LABEL } from "./profileDetails";
import { EmptyNote, ResumeText } from "./ProfileBits";

function PositionItem({ position }: { position: Position }) {
  const employment = EMPLOYMENT_LABEL[position.employment_type];
  const period = formatPeriod(position.start_date, position.end_date, position.is_current);
  const technologies = cleanList(position.technologies);
  const description = position.description?.trim();
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h4 className="font-medium text-fg">{position.title}</h4>
          {(position.organization || period) && (
            <p className="text-sm text-fg-muted">{joinDefined([position.organization, period])}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {position.is_current && <Badge tone="success">Current</Badge>}
          {employment && <Badge tone="neutral">{employment}</Badge>}
        </div>
      </div>
      {description && <ResumeText>{description}</ResumeText>}
      {technologies.length > 0 && (
        <TagList items={technologies} label={`Technologies: ${position.title}`} className="mt-2" />
      )}
    </li>
  );
}

function PositionList({ positions, label, empty }: { positions: Position[]; label: string; empty: string }) {
  if (positions.length === 0) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <ul aria-label={label} className="divide-y divide-line">
      {positions.map((p, i) => (
        // Positions have no id; index within the extracted list is stable for this render.
        <PositionItem key={`${i}-${p.title}`} position={p} />
      ))}
    </ul>
  );
}

/** Professional roles and internships, kept apart exactly as the backend extracted them. */
export function ExperienceSection({ profile }: { profile: CandidateProfile }) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-3 text-sm font-semibold text-fg">Professional experience</h3>
        <PositionList positions={profile.previous_roles ?? []} label="Professional experience" empty="No professional roles were extracted." />
      </div>
      <div>
        <h3 className="mb-3 text-sm font-semibold text-fg">Internships</h3>
        <PositionList positions={profile.internships ?? []} label="Internships" empty="No internships were extracted." />
      </div>
    </div>
  );
}
