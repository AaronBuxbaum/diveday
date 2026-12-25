/**
 * **What a diver came for**, in one optional tap on the booking form (ADR
 * 20260904-reef-all-the-way-down, D12/#1172, with D23/#1183 folded into the
 * count below).
 *
 * The question the shipped form asked as a 300-character textarea — "what kind
 * of dive would make your day?" — which a crew had to read seat by seat and
 * which arrived in whatever language the diver typed. Five plain answers make
 * the same question countable, and a count is what a divemaster can act on
 * before a boat leaves.
 *
 * **Nothing in this file gates anything.** There is no ranking, no minimum, no
 * pairing. D12's boundary and D23's are the same sentence — a soft cue, never a
 * promise or a pairing rule — so a shop that reads the tally and does nothing
 * has lost nothing, and a diver who answers nothing is not a diver with a gap
 * in their record.
 */
export type DiveIntent = (typeof DIVE_INTENTS)[number];

/**
 * The five answers, in the order they are offered and counted.
 *
 * `easing_back` leads because it is the one answer the product acts on (D18's
 * offers hang off it), and the rest run from the most specific interest to the
 * least.
 */
export const DIVE_INTENTS = ["easing_back", "small_life", "a_wreck", "skills", "good_day"] as const;

/** One answer and how many divers on this departure gave it. Never a name. */
export type DiveIntentCount = { intent: DiveIntent; count: number };

/** Project counts in the order the answers are offered, omitting silence. */
export function orderedDiveIntentCounts(
  counts: ReadonlyMap<DiveIntent, number>,
): DiveIntentCount[] {
  return DIVE_INTENTS.flatMap((intent) => {
    const count = counts.get(intent) ?? 0;
    return count > 0 ? [{ intent, count }] : [];
  });
}
