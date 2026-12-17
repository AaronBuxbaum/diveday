import { randomUUID } from "node:crypto";

/**
 * Sentinels erasure writes into NOT NULL columns (ADR 20260802-diver-data-erasure): data values, not copy,
 * bracketed and lowercase so no surface mistakes one for a real name or number, in any locale.
 */
export const ANONYMIZED_PERSON_NAME = "[anonymized]";

/** Replacement for free prose that a NOT NULL / non-blank check forbids clearing. */
export const REDACTED_TEXT = "[redacted]";

/** For a NOT NULL column inside a unique index: a fixed sentinel would collide on the second erasure. */
export function redactedUniqueValue(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}
