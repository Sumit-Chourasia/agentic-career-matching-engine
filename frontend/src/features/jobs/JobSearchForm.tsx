import { Search } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Field, Input, Select } from "../../components/ui/Input";
import { labelOf } from "./jobFormat";
import { type CriteriaErrors, EMPTY_CRITERIA, type SearchCriteria, validateCriteria } from "./searchRequest";

const REMOTE_TYPES: SearchCriteria["remoteTypes"] = ["remote", "hybrid", "onsite"];
const SENIORITY: SearchCriteria["seniority"] = ["intern", "junior", "mid", "senior", "staff"];
const EMPLOYMENT: SearchCriteria["employmentTypes"] = ["full_time", "part_time", "contract", "internship"];

function Check({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="inline-flex items-center gap-2 text-sm text-fg">
      <input
        type="checkbox"
        className="size-4 accent-brand-600"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

function CheckGroup<T extends string>({
  legend,
  options,
  value,
  onChange,
  disabled = false,
}: {
  legend: string;
  options: T[];
  value: T[];
  onChange: (value: T[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="disabled:opacity-55">
      <legend className="mb-1.5 text-sm font-medium text-fg">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((o) => (
          <Check
            key={o}
            label={labelOf(o) ?? o}
            checked={value.includes(o)}
            onChange={(on) => onChange(on ? [...value, o] : value.filter((v) => v !== o))}
          />
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The search form. It searches on submit only, never while typing: a typed search costs the
 * backend one AI embedding request.
 */
export function JobSearchForm({ applied, onSearch }: { applied: SearchCriteria; onSearch: (c: SearchCriteria) => void }) {
  const [draft, setDraft] = useState(applied);
  const [errors, setErrors] = useState<CriteriaErrors>({});
  const set = (patch: Partial<SearchCriteria>) => setDraft((d) => ({ ...d, ...patch }));

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateCriteria(draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onSearch(draft);
  }

  function clear() {
    setDraft(EMPTY_CRITERIA);
    setErrors({});
    onSearch(EMPTY_CRITERIA);
  }

  return (
    <form role="search" aria-label="Search jobs" onSubmit={submit} noValidate className="space-y-5">
      <Field
        label="Keywords"
        hint="Describe the job you want. If Gemini is set up, each new page of a typed search uses one AI embedding request."
        error={errors.query}
      >
        {(p) => (
          <Input {...p} value={draft.query} onChange={(e) => set({ query: e.target.value })} placeholder="e.g. Python backend developer" />
        )}
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Field label="Location" error={errors.location}>
            {(p) => <Input {...p} value={draft.location} onChange={(e) => set({ location: e.target.value })} />}
          </Field>
          <Check
            label="Also show remote jobs"
            checked={draft.includeRemoteInLocation}
            onChange={(v) => set({ includeRemoteInLocation: v })}
          />
        </div>
        <div className="space-y-2">
          <Field label="Minimum salary (USD per year)" error={errors.minSalary}>
            {(p) => (
              <Input {...p} inputMode="numeric" value={draft.minSalary} onChange={(e) => set({ minSalary: e.target.value })} />
            )}
          </Field>
          <Check
            label="Also show jobs with no listed salary"
            checked={draft.includeUnknownSalary}
            onChange={(v) => set({ includeUnknownSalary: v })}
          />
        </div>
        <Field label="Technologies" hint="Separate with commas, e.g. python, docker" error={errors.technologies}>
          {(p) => <Input {...p} value={draft.technologies} onChange={(e) => set({ technologies: e.target.value })} />}
        </Field>
        <Field label="Technology match">
          {(p) => (
            <Select
              {...p}
              value={draft.technologyMatch}
              onChange={(e) => set({ technologyMatch: e.target.value === "all" ? "all" : "any" })}
            >
              <option value="any">Any of them</option>
              <option value="all">All of them</option>
            </Select>
          )}
        </Field>
      </div>

      <Check label="Remote only" checked={draft.remoteOnly} onChange={(v) => set({ remoteOnly: v })} />
      <CheckGroup
        legend="Work arrangement"
        options={REMOTE_TYPES}
        value={draft.remoteTypes}
        onChange={(remoteTypes) => set({ remoteTypes })}
        disabled={draft.remoteOnly}
      />
      <CheckGroup legend="Seniority" options={SENIORITY} value={draft.seniority} onChange={(seniority) => set({ seniority })} />
      <CheckGroup
        legend="Employment type"
        options={EMPLOYMENT}
        value={draft.employmentTypes}
        onChange={(employmentTypes) => set({ employmentTypes })}
      />

      <div className="flex flex-wrap gap-2">
        <Button type="submit">
          <Search aria-hidden="true" /> Search jobs
        </Button>
        <Button variant="secondary" onClick={clear}>
          Clear all
        </Button>
      </div>
    </form>
  );
}
