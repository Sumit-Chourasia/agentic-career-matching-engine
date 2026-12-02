import { CheckCircle2, CircleDashed } from "lucide-react";

import type { CandidateProfile, ProfileSkill } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { TagList } from "../../components/ui/TagList";
import { cleanList, countEvidence, formatConfidence, SKILL_CONTEXT_LABEL, skillSections } from "./profileDetails";
import { EmptyNote } from "./ProfileBits";

/** How a skill was established. The backend verifies "stated" skills are literally named in the resume. */
function EvidenceMark({ skill }: { skill: ProfileSkill }) {
  const stated = skill.evidence_type === "explicitly_stated";
  return stated ? (
    <Badge tone="brand">
      <CheckCircle2 aria-hidden="true" />
      {skill.name}
      <span className="sr-only">, stated in resume</span>
    </Badge>
  ) : (
    <Badge tone="neutral" className="border-dashed">
      <CircleDashed aria-hidden="true" />
      {skill.name}
      <span className="text-[0.6875rem] font-normal text-fg-subtle">inferred</span>
    </Badge>
  );
}

function EvidenceDetails({ label, skills }: { label: string; skills: ProfileSkill[] }) {
  return (
    <details className="group mt-2 text-xs">
      <summary className="cursor-pointer select-none rounded-sm font-medium text-brand-700">
        Show evidence for {skills.length} {skills.length === 1 ? "skill" : "skills"}
      </summary>
      <ul aria-label={`Evidence: ${label}`} className="mt-2 space-y-2.5 border-l-2 border-line pl-3">
        {skills.map((skill) => {
          const contexts = (skill.contexts ?? []).map((c) => SKILL_CONTEXT_LABEL[c]).filter((c): c is string => c !== null);
          return (
            <li key={skill.normalized_name || skill.name}>
              <p className="font-medium text-fg">
                {skill.name}{" "}
                <span className="font-normal text-fg-muted">
                  · {skill.evidence_type === "explicitly_stated" ? "Stated in resume" : "Inferred from context"}
                  {contexts.length > 0 && ` · ${contexts.join(", ")}`}
                </span>
              </p>
              {skill.evidence ? (
                <blockquote className="mt-1 border-l-2 border-brand-200 pl-2 italic text-fg-muted">“{skill.evidence}”</blockquote>
              ) : (
                <p className="mt-1 text-fg-subtle">No supporting quote was found in the resume.</p>
              )}
              <p className="mt-0.5 text-fg-subtle">Extraction confidence: {formatConfidence(skill.confidence)}</p>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * All extracted skills, grouped as the backend groups them. Skills that carry evidence are marked
 * "stated" or "inferred", with their verbatim resume quote behind a disclosure. Primary stack and
 * soft skills are plain strings in the schema, so they have no evidence to show.
 */
export function SkillsSection({ profile }: { profile: CandidateProfile }) {
  const sections = skillSections(profile);
  const primary = cleanList(profile.primary_stack);
  const soft = cleanList(profile.soft_skills);
  if (sections.length === 0 && primary.length === 0 && soft.length === 0) {
    return <EmptyNote>No skills were extracted from this resume.</EmptyNote>;
  }
  const { stated, inferred } = countEvidence(sections);

  return (
    <div className="space-y-6">
      {sections.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-brand-600" aria-hidden="true" />
            {stated} stated in the resume
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CircleDashed className="size-3.5 text-fg-subtle" aria-hidden="true" />
            {inferred} inferred from context
          </span>
          <span className="text-fg-subtle">
            Confidence values are reported by extraction and are not calibrated; matching weighs stated skills above inferred ones.
          </span>
        </div>
      )}

      {primary.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-fg">Primary stack</h3>
          <TagList items={primary} label="Primary stack" tone="brand" />
        </div>
      )}

      {sections.map(({ label, skills }) => (
        <div key={label}>
          <h3 className="mb-2 text-sm font-semibold text-fg">{label}</h3>
          <ul aria-label={label} className="flex flex-wrap gap-1.5">
            {skills.map((skill) => (
              <li key={skill.normalized_name || skill.name}>
                <EvidenceMark skill={skill} />
              </li>
            ))}
          </ul>
          <EvidenceDetails label={label} skills={skills} />
        </div>
      ))}

      {soft.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-fg">Soft skills</h3>
          <TagList items={soft} label="Soft skills" />
        </div>
      )}
    </div>
  );
}
