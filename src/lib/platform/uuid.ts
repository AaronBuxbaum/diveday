/** Version-agnostic: it keeps arbitrary input out of an `eq(id, …)`, not police versions. */
export const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const UUID_PATTERN = new RegExp(`^${UUID_SOURCE}$`, "i");

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * A URL-supplied id narrowed to something a `uuid` column can compare, or `undefined` ("no
 * filter"): Postgres raises on a malformed literal, so a hand-edited URL would be a 500. Kept at
 * the URL boundary, not in `src/db`, which must not silently drop a filter.
 */
export function uuidParam(value: string | null | undefined): string | undefined {
  return value && isUuid(value) ? value : undefined;
}
