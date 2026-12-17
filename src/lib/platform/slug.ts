/**
 * A name a shop typed, as a URL segment: accents fold, anything else becomes one hyphen, an empty
 * result takes `fallback`. A collision appends `-2`, `-3`, counted inside the length cap so the
 * search terminates.
 */
export function slugFrom(
  name: string,
  { max, fallback, taken = [] }: { max: number; fallback: string; taken?: Iterable<string> },
): string {
  const base =
    name
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/g, "") || fallback;
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const stem = base.slice(0, max - suffix.length).replace(/-+$/g, "");
    const candidate = `${stem}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}
