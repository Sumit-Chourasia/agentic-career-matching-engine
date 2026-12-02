import type { CandidateProfile } from "../../api/types";
import { Badge } from "../../components/ui/Badge";
import { TagList } from "../../components/ui/TagList";
import { cleanList, PROJECT_CONTEXT_LABEL } from "./profileDetails";
import { EmptyNote, ResumeText } from "./ProfileBits";

export function ProjectsSection({ profile }: { profile: CandidateProfile }) {
  const projects = profile.projects ?? [];
  if (projects.length === 0) return <EmptyNote>No projects were extracted.</EmptyNote>;
  return (
    <ul aria-label="Projects" className="divide-y divide-line">
      {projects.map((project, i) => {
        const context = PROJECT_CONTEXT_LABEL[project.context];
        const technologies = cleanList(project.technologies);
        const description = project.description?.trim();
        return (
          <li key={`${i}-${project.name}`} className="py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium text-fg">{project.name}</h3>
              {context && <Badge tone="neutral">{context}</Badge>}
            </div>
            {description && <ResumeText>{description}</ResumeText>}
            {technologies.length > 0 && (
              <TagList items={technologies} label={`Technologies: ${project.name}`} className="mt-2" />
            )}
          </li>
        );
      })}
    </ul>
  );
}
