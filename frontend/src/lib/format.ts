/** Display formatting. Pure functions: no fallbacks that invent data; missing input gives null. */

const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric", timeZone: "UTC" });

/** ISO timestamp from the API -> "12 Nov 2026" (in the user's locale). */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateFormat.format(date);
}

/**
 * Resume position dates are "YYYY-MM" or "YYYY" (see the Position schema). Anything else is
 * shown exactly as extracted rather than guessed at.
 */
export function formatYearMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month) return monthFormat.format(new Date(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1)));
  return value;
}

/** "Jan 2022 – Present", "2019 – 2021", "Since Mar 2020", "Current role", or null when nothing was extracted. */
export function formatPeriod(start: string | null | undefined, end: string | null | undefined, isCurrent: boolean): string | null {
  const from = formatYearMonth(start);
  if (!from && isCurrent) return "Current role";
  const to = isCurrent ? "Present" : formatYearMonth(end);
  if (from && to) return `${from} – ${to}`;
  if (from) return `Since ${from}`;
  if (to) return `Until ${to}`;
  return null;
}

/** Joins the parts that exist: ["Engineer", null, "Acme"] -> "Engineer · Acme". */
export function joinDefined(parts: readonly (string | number | null | undefined)[], separator = " · "): string {
  return parts.filter((p) => p !== null && p !== undefined && p !== "").join(separator);
}
