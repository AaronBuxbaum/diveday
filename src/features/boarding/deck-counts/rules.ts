/**
 * The deck count: heads a captain counted at one roll-call checkpoint, crew included. Informs, never
 * gates (ADR 20260804-crew-roll-call-is-per-person).
 */

/** The largest count the form takes; the table's check says the same. */
export const DECK_COUNT_MAX = 999;

/** An empty box is null, never zero: an untyped zero would read as an empty boat. */
export function parseDeckCount(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const counted = Number(trimmed);
  return counted <= DECK_COUNT_MAX ? counted : null;
}

export type DeckCountComparison =
  | { kind: "matches"; counted: number }
  | { kind: "differs"; counted: number; aboard: number };

/** Null when nobody has entered one. */
export function compareDeckCount(
  counted: number | null,
  aboard: number,
): DeckCountComparison | null {
  if (counted === null) return null;
  return counted === aboard ? { kind: "matches", counted } : { kind: "differs", counted, aboard };
}
