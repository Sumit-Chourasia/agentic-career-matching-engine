import type { CandidateProfile } from "../../api/types";
import { TagList } from "../../components/ui/TagList";
import { preferences } from "./profileDetails";
import { EmptyNote } from "./ProfileBits";

/** Only preferences the resume states; nothing is assumed from the rest of the profile. */
export function PreferencesSection({ profile }: { profile: CandidateProfile }) {
  const items = preferences(profile);
  if (items.length === 0) return <EmptyNote>The resume states no job preferences.</EmptyNote>;
  return (
    <dl className="space-y-4">
      {items.map(({ label, value }) => (
        <div key={label}>
          <dt className="mb-1 text-xs font-medium text-fg-subtle">{label}</dt>
          <dd className="text-sm text-fg">
            {Array.isArray(value) ? <TagList items={value} label={label} /> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
