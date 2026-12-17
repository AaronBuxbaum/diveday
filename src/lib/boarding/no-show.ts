import type { SimilarDeparture } from "@/lib/bookings/similar-departures";
import { nowDate } from "@/lib/time/clock";
import { hasCrossed } from "@/lib/trips/departure-clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * Whether a staffer may record that a diver never turned up, and what the shop can do with the seat.
 * The confirm tap is the seat release; nothing releases on a timer (ADR 20260911-the-confirm-tap-is-the-release).
 * Codes only (ADR 20260731-domain-layer-copy-leaks).
 */

/**
 * Whether this booking status holds a seat against capacity: only `booked`. SQL capacity counts read
 * `seatHeld` (src/db/trips/trips-queries.ts) so a missed call site cannot show a false "Full" or oversell.
 */
export function seatIsHeld(status: string): status is "booked" {
  return status === "booked";
}

/**
 * What the counter may do with a seat, or why not.
 * - `already_boarded`: the crew's roll call put this diver on the boat; a statement at the boat outranks
 *   the desk. Boarding after a no-show takes the released seat back (`reclaimReleasedSeat`).
 * - `already_missing_after_dive`: recorded not back aboard after a dive — a different next move
 *   (radio the boat), so a different sentence.
 * - `already_marked`: a second device or tap. `not_booked`: cancelled is a courtesy, not a no-show.
 * - `trip_cancelled`, `before_departure`, `window_closed` (history now; correct it on the booking).
 */
export type NoShowGate =
  | "eligible"
  | "already_boarded"
  | "already_missing_after_dive"
  | "presence_uncertain"
  | "already_marked"
  | "not_booked"
  | "trip_cancelled"
  | "before_departure"
  | "window_closed";

export type NoShowGateInput = {
  bookingStatus: string;
  /**
   * The crew's roll call puts this diver on the water (`standingResultMeansSailed`, read by
   * `onTheWaterByRollCall`), naming which statement stands; null is neither. A departure
   * `not_boarded` is not this. The writer and the door are fed the same answer.
   */
  onTheWater: "boarded" | "missing_after_dive" | "uncertain" | null;
  tripStatus: "scheduled" | "cancelled";
  startsAt: Date;
  now: Date;
};

/**
 * The window a no-show can be recorded in: from departure (not the dock call — late is not absent)
 * until the departure clock's `desk_closes` rung, so the door never outlives its row. See {@link noShowClaim}.
 */
export function noShowGate(input: NoShowGateInput): NoShowGate {
  // Safety first: a diver on the water is never a no-show, whatever else holds.
  if (input.onTheWater === "boarded") return "already_boarded";
  if (input.onTheWater === "missing_after_dive") return "already_missing_after_dive";
  if (input.onTheWater === "uncertain") return "presence_uncertain";
  if (input.bookingStatus === "no_show") return "already_marked";
  if (!seatIsHeld(input.bookingStatus)) return "not_booked";
  if (input.tripStatus === "cancelled") return "trip_cancelled";
  const departure = { startsAt: input.startsAt };
  if (!hasCrossed("scheduled_start", departure, input.now)) return "before_departure";
  if (hasCrossed("desk_closes", departure, input.now)) return "window_closed";
  return "eligible";
}

/**
 * What the staffer is claiming, either side of {@link hasSailed}: `frees_seat` while the boat is
 * loading; `did_not_dive` once it is gone — a statement about a person (no recap, no tip, no review,
 * day struck from their count). With no roll call, the words on the door are the only guard against a mis-tap.
 */
export type NoShowClaim = "frees_seat" | "did_not_dive";

export function noShowClaim(input: { startsAt: Date; now: Date }): NoShowClaim {
  // `hasSailed`, never a second departure buffer.
  return hasSailed(input.startsAt, input.now) ? "did_not_dive" : "frees_seat";
}

/**
 * What the shop can do once a staffer released the seat, in precedence: the wait list (a buyer for
 * this seat), then rebooking this diver (`similarDepartures`), then nothing, said plainly.
 */
export type SalvageOffer =
  | { kind: "waitlist"; count: number }
  | { kind: "rebook"; departures: readonly SimilarDeparture[] }
  | { kind: "none" };

export function salvageOffer(input: {
  /** Wait-list entries on this departure nobody has invited yet. */
  waitlistCount: number;
  /** Days the diver who missed could be put on instead — `similarDepartures`. */
  alternatives: readonly SimilarDeparture[];
}): SalvageOffer {
  if (input.waitlistCount > 0) return { kind: "waitlist", count: input.waitlistCount };
  if (input.alternatives.length > 0) return { kind: "rebook", departures: input.alternatives };
  return { kind: "none" };
}

/**
 * Whether an existing row can be taken again as a new booking: cancelled always, `no_show` only
 * while the departure is ahead; after that the mark is the record.
 */
export function rowCanBeReactivated(status: string, startsAt: Date): boolean {
  return (
    status === "cancelled" || (status === "no_show" && startsAt.getTime() > nowDate().getTime())
  );
}
