import type { OnTheWater } from "@/db/boarding/manifests";

import type { ARRIVAL_RETRACTION_SUPERSEDED } from "@/lib/boarding/arrival";
import type { ReadinessResult } from "@/lib/boarding/readiness";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";

export type CheckInQueueRow = {
  bookingId: string;
  personId: string;
  personName: string;
  email: string | null;
  /** For the guardian rule; null when the shop never asked (ADR 20260907-guardian-co-signature). */
  dateOfBirth: string | null;
  /** The name a held seat was booked under (H-20260724-one-person-per-email); null when not held. */
  identityBookedAs: string | null;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  /** `no_show` stays in the queue so a diver who walks in late has an Undo to walk back to. */
  bookingStatus: "booked" | "no_show";
  /** The arrival trail's newest word is `arrived` on a held seat (`seatCheckedIn`). Not a seat status. */
  checkedIn: boolean;
  /** On a released seat, why the desk turned the diver away; null on a plain "Not here". */
  turnedAwayReason: TurnAwayReason | null;
  turnedAwayAt: Date | null;
  /** Already filtered through `runningLateShown`. */
  runningLateAt: Date | null;
  readiness: ReadinessResult;
  /** The diver's latest departure roll-call record is "boarded". Arrived and aboard are different questions. */
  boarded: boolean;
  /**
   * The crew's roll call places this diver at sea: `boarded` at any checkpoint, or `not_boarded` at an
   * after-dive one (missing). What `noShowGate` refuses on; wider than `boarded`.
   */
  onTheWater: OnTheWater;
  /** No usable emergency contact (a name and a phone). Never a boarding blocker; a nudge at the counter. */
  missingEmergencyContact: boolean;
  /** The diver's first seat with the shop, counting migrated visits too (ADR 20260725-import-prior-visits). */
  firstVisit: boolean;
};

/**
 * What a device queued offline, through the same writer as a live tap (ADR 20260907-the-counter-survives-offline):
 * the same staff gate, checks and live readiness re-read.
 */
export type ArrivalOfflineInput = {
  source?: "live" | "offline";
  clientEventId?: string;
  occurredAt?: Date;
  offlineSnapshotSavedAt?: Date;
  /** The departure the desk or device saw the seat on; a seat moved since refuses the tap. */
  expectedTripId?: string;
};

/** Refusals only an offline queue can earn, excluded from the counter's `?notice=` map. */
export type ArrivalOfflineRefusal =
  | "newer_event_exists"
  | typeof ARRIVAL_RETRACTION_SUPERSEDED
  | "snapshot_invalid"
  | "boarded";

export type CheckInOutcome =
  | { ok: true; bookingId: string; personName: string; duplicate?: boolean }
  | {
      ok: false;
      reason:
        | "not_found"
        | "already_checked_in"
        | "not_bookable"
        | "not_ready"
        | "staff_not_found"
        | "newer_event_exists"
        | "snapshot_invalid";
      blockers?: ReadinessResult["blockers"];
      // Only on `not_ready`, to link back to the diver's Trip row.
      tripId?: string;
    };

export type UndoCheckInOutcome =
  | { ok: true; bookingId: string; personName: string; duplicate?: boolean }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_checked_in"
        | "staff_not_found"
        | "newer_event_exists"
        | typeof ARRIVAL_RETRACTION_SUPERSEDED
        | "snapshot_invalid"
        /** Offline only: the rail has since recorded this diver aboard. */
        | "boarded";
    };
