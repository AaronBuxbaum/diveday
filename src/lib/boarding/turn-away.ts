import { heldSeatBlockers } from "@/lib/people/identity-match";
import { arrivalsWindow } from "@/lib/trips/departure-clock";
import type { ReadinessBlocker, ReadinessBlockerCode, ReadinessResult } from "./readiness";

/**
 * "Turned away" at the desk (H-20261015-who-may-turn-someone): seen, could not board, and why. The
 * reason is a category from the row's own blockers, never the evidence. Any active staff, blocked rows
 * only; frees the seat like a no-show. Codes only (ADR 20260731-domain-layer-copy-leaks).
 */

export const TURN_AWAY_REASONS = [
  "medical",
  "waiver",
  "card",
  "age",
  "identity",
  "payment",
] as const;

export type TurnAwayReason = (typeof TURN_AWAY_REASONS)[number];

export function isTurnAwayReason(value: string): value is TurnAwayReason {
  return (TURN_AWAY_REASONS as readonly string[]).includes(value);
}

/**
 * Which reason each blocker allows; total, so a new code fails to compile. `null` says nothing about
 * the diver (setup, failed lookup). `medical` is its own word; the answers stay on the release.
 */
const REASON_FOR_BLOCKER: Record<ReadinessBlockerCode, TurnAwayReason | null> = {
  requirements_not_configured: null,
  readiness_unavailable: null,
  identity_unconfirmed: "identity",
  waiver_not_sent: "waiver",
  waiver_lapsed: "waiver",
  waiver_runs_out: "waiver",
  waiver_pending: "waiver",
  guardian_signature_missing: "waiver",
  course_form_unsigned: "waiver",
  course_form_guardian_missing: "waiver",
  // The desk's own record is wrong; it says nothing about the diver.
  training_mark_invalid: null,
  medical_review: "medical",
  medical_not_cleared: "medical",
  waiver_seal_failed: "waiver",
  certification_missing: "card",
  certification_pending: "card",
  certification_self_declared: "card",
  certification_insufficient: "card",
  certification_in_training: "card",
  certification_not_yet: "card",
  specialty_missing: "card",
  specialty_pending: "card",
  specialty_import_unconfirmed: "card",
  nitrox_missing: "card",
  nitrox_pending: "card",
  nitrox_self_declared: "card",
  under_minimum_age: "age",
  payment_due: "payment",
  payment_refunded: "payment",
};

/**
 * The reasons this row's blockers allow, in order, deduplicated. While `identity_unconfirmed` stands,
 * filtered through `heldSeatBlockers` so a stranger's medical hold never becomes this seat's reason.
 */
export function turnAwayReasons(readiness: {
  status: ReadinessResult["status"];
  blockers: readonly ReadinessBlocker[];
}): TurnAwayReason[] {
  if (readiness.status === "ready") return [];
  const allowed = new Set(
    heldSeatBlockers(readiness.blockers)
      .map((blocker) => REASON_FOR_BLOCKER[blocker.code])
      .filter(Boolean),
  );
  return TURN_AWAY_REASONS.filter((reason) => allowed.has(reason));
}

/**
 * Whether the desk may record this turn-away, or why not:
 * - `already_boarded` / `already_missing_after_dive`: as `noShowGate`, the roll call wins.
 * - `already_marked`: the seat is freed once. `sailed`: checked in and the boat left; presumed aboard.
 * - `not_booked`, `trip_cancelled`, `outside_window` (`arrivalsWindow`).
 * - `not_blocked`: blocked rows only. `reason_not_blocking`: not one of this row's blockers.
 * Open before the start time, unlike "Not here".
 */
export type TurnAwayGate =
  | "eligible"
  | "already_boarded"
  | "already_missing_after_dive"
  | "presence_uncertain"
  | "already_marked"
  | "sailed"
  | "not_booked"
  | "trip_cancelled"
  | "outside_window"
  | "not_blocked"
  | "reason_not_blocking";

export type TurnAwayGateInput = {
  bookingStatus: string;
  /** Seen by the desk (the arrival trail's word); read under the seat lock by the writer. */
  checkedIn: boolean;
  /** As `NoShowGateInput.onTheWater`: `onTheWaterByRollCall` (src/db/boarding/manifests/). */
  onTheWater: "boarded" | "missing_after_dive" | "uncertain" | null;
  tripStatus: "scheduled" | "cancelled";
  startsAt: Date;
  now: Date;
  /** Live readiness, re-read by the writer under the seat's lock. */
  readiness: { status: ReadinessResult["status"]; blockers: readonly ReadinessBlocker[] };
  reason: TurnAwayReason;
};

export function turnAwayGate(input: TurnAwayGateInput): TurnAwayGate {
  const door = turnAwayDoor(input);
  if (door !== "eligible") return door;
  if (!turnAwayReasons(input.readiness).includes(input.reason)) return "reason_not_blocking";
  return "eligible";
}

/** Whether the door may exist on this row at all; the writer and the desk ({@link turnAwayOffer}) share it. */
function turnAwayDoor(
  input: Omit<TurnAwayGateInput, "reason">,
): Exclude<TurnAwayGate, "reason_not_blocking"> {
  // Safety first, ahead of every other condition so none of them can mask it.
  if (input.onTheWater === "boarded") return "already_boarded";
  if (input.onTheWater === "missing_after_dive") return "already_missing_after_dive";
  if (input.onTheWater === "uncertain") return "presence_uncertain";
  if (input.bookingStatus === "no_show") return "already_marked";
  if (input.bookingStatus !== "booked") return "not_booked";
  // The scheduled start, as `noShowGate`, not `hasSailed`'s buffered hour.
  if (input.checkedIn && input.now.getTime() >= input.startsAt.getTime()) {
    return "sailed";
  }
  if (input.tripStatus === "cancelled") return "trip_cancelled";
  const window = arrivalsWindow(input.now);
  if (input.startsAt < window.from || input.startsAt > window.to) return "outside_window";
  if (input.readiness.status === "ready") return "not_blocked";
  return "eligible";
}

/** The reasons the desk may offer; empty wherever {@link turnAwayGate} would refuse. */
export function turnAwayOffer(input: Omit<TurnAwayGateInput, "reason">): TurnAwayReason[] {
  return turnAwayDoor(input) === "eligible" ? turnAwayReasons(input.readiness) : [];
}
