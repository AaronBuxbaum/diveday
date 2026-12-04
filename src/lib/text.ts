/** Trimmed text, or null when nothing but whitespace was given. */
export function trimmedOrNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** A string's size in UTF-8 bytes, the unit request and log budgets are counted in. */
export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
