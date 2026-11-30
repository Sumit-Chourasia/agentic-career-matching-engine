/** Joins class names, skipping falsy values. Variant maps are kept conflict-free by design. */
export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}
