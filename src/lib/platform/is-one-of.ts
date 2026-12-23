export function isOneOf<const T>(known: readonly T[], value: unknown): value is T {
  return known.some((candidate) => candidate === value);
}
