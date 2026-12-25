/**
 * **Money held after a cancel** (glossary: "Owed after cancel"): why a cancelled seat that still
 * holds captured money is waiting on a person, and who cancelled it.
 *
 * Two kinds, and the list says which:
 *
 * - **Owed back**: the diver cancelled inside the trip's stated window (or the shop removed them
 *   inside it), so the money is theirs, and it could not go back by itself — it was paid at the
 *   counter, the card refund could not be sent, or Stripe refused it.
 * - **Decide: refund or keep**: nothing says the money is owed. The trip states no cancellation
 *   window, the desk turned the diver away, or crew who may not move money removed the seat.
 */
export const OWED_AFTER_CANCEL_REASONS = [
  "counter_payment",
  "card_not_sent",
  "refund_failed",
  "no_policy",
  "turned_away",
  "crew_removed",
] as const;

export type OwedAfterCancelReason = (typeof OWED_AFTER_CANCEL_REASONS)[number];

export const CANCELLED_BY = ["diver", "shop"] as const;

export type CancelledBy = (typeof CANCELLED_BY)[number];

const DECIDE: ReadonlySet<OwedAfterCancelReason> = new Set([
  "no_policy",
  "turned_away",
  "crew_removed",
]);

/** True when nothing says the money is owed, and a person decides whether to refund or keep it. */
export function owedAfterCancelIsADecision(reason: OwedAfterCancelReason): boolean {
  return DECIDE.has(reason);
}

export const AFTER_DEADLINE = ["refund", "keep"] as const;
export type AfterDeadline = (typeof AFTER_DEADLINE)[number];
