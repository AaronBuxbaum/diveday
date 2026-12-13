import type { OnTheWater } from "@/db/boarding/manifests";

import type { ARRIVAL_RETRACTION_SUPERSEDED } from "@/lib/boarding/arrival";
import type { ReadinessResult } from "@/lib/boarding/readiness";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";

export type CheckInQueueRow = {
  bookingId: string;
  personId: string;
  personName: string;
  email: string | null;
  /**
   * For the guardian rule (`src/lib/people/guardian.ts`): a minor's paper release
   * names its co-signer, so the counter's own paper-signature form has to know
   * whether to ask (ADR 20260907-guardian-co-signature). Null when the shop
   * never asked — the rule fails open, as H-20260724-certification-levels-agency-rules's minimum-age gate does.
   */
  dateOfBirth: string | null;
  /**
   * The name a held seat was booked under (H-20260724-one-person-per-email), so
   * the counter can name both people. Null on every seat not held.
   */
  identityBookedAs: string | null;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  /**
   * `no_show` is here because the row must not vanish the instant a staffer
   * releases the seat: the diver who walks in as the lines come
   * off needs an Undo to walk back to, and the shop needs somewhere to be told
   * who is waiting for the seat. It leaves the queue when the arrivals window
   * does, like every other row.
   */
  bookingStatus: "booked" | "no_show";
  /**
   * The desk has this diver seen: the seat is held and the arrival trail's
   * newest word is `arrived` (`seatCheckedIn`, src/db/boarding/arrival-provenance.ts).
   * Not a seat status: a released seat keeps its sighting
   * standing, and this reads false on it.
   */
  checkedIn: boolean;
  /**
   * On a released seat, why the desk turned the diver away (H-20261015-who-may-turn-someone); null on a
   * plain "Not here" and on every seat still held. The two are different
   * statements — seen and refused, or never came — and every surface that
   * reads the release says which.
   */
  turnedAwayReason: TurnAwayReason | null;
  /**
   * When the desk turned the diver away: the fact itself, which erasure keeps
   * when it clears the category. Null on a plain "Not here".
   */
  turnedAwayAt: Date | null;
  /**
   * When the diver said they are running late (J3), on a seat still to
   * arrive; null otherwise. Already filtered through `runningLateShown`, so a
   * reader never shows it on an arrived or released seat.
   */
  runningLateAt: Date | null;
  readiness: ReadinessResult;
  /**
   * The diver's latest departure roll-call record on the manifest is
   * "boarded". Check-in and boarding are two different questions — arrived
   * vs. aboard — and arrival used to have exactly one reader in the app
   * (this queue itself never showed boarding). See `checkedIn` on
   * `ManifestDiverInput` for the manifest's half of the same fix.
   */
  boarded: boolean;
  /**
   * **The crew's own roll call puts this diver on the water**, which is a wider
   * question than the badge above and is asked for a different reason: it is
   * what `noShowGate` refuses on (src/lib/boarding/no-show.ts). True on a `boarded`
   * standing at **any** checkpoint, and on a `not_boarded` standing at an
   * **after-dive** one — "did not come back from the dive" rather than "never
   * came", which is the manifest holding them as missing.
   *
   * Separate from `boarded` rather than replacing it, because the two are
   * genuinely different facts: the badge says the crew counted this diver onto
   * the boat at the dock, and this says the shop's records place them at sea.
   * Feeding the gate the badge's narrower answer is what drew "Did not dive?"
   * over a diver the crew were still looking for — the writer refused the tap,
   * so no seat was lost, but the counter spent two taps inviting the desk to
   * write off a missing person.
   */
  onTheWater: OnTheWater;
  /**
   * No **usable** emergency contact on this diver's record — the same test
   * Today's Contact rows apply (`missingEmergencyContactByTrip` in
   * `src/features/day/today/today-reader.ts`): a name *and* a phone, because a name with no number
   * reads as "on file" and is unreachable in an incident.
   *
   * Never a boarding blocker. It is a nudge the counter can settle in the ten
   * seconds the diver is standing there, which is the one moment in the day
   * when asking costs nothing (ADR 20260827-clearwater-surface-language,
   * decision 9).
   */
  missingEmergencyContact: boolean;
  /**
   * This seat is the diver's **first** with the shop, counting DiveDay's own
   * bookings *and* the visits a migration carried across
   * (ADR 20260725-import-prior-visits) — the merged-history semantics
   * `src/features/after-the-dive/recap/store.ts` reads for its visit count. Counting native bookings
   * alone would greet a ten-year regular whose history arrived in a CSV as a
   * newcomer, which is worse than saying nothing.
   *
   * Batched over the whole queue, never one query per row.
   */
  firstVisit: boolean;
};

/**
 * What a device queued at the counter with no signal, carried alongside the
 * ordinary inputs rather than as a second function (ADR
 * 20260907-the-counter-survives-offline).
 *
 * One writer for both doors is the whole point: an offline arrival takes the
 * *same* staff gate, the same trip and booking checks and the same live
 * readiness re-read a staffer standing at the desk takes, and reaches them by
 * the same path rather than by a parallel one somebody has to remember to keep
 * in step. What the offline branch adds is only what a queue needs and a
 * present human does not — idempotency, a staleness bound, and the two
 * orderings below.
 */
export type ArrivalOfflineInput = {
  source?: "live" | "offline";
  /** Device-generated idempotency key. Required for an offline tap. */
  clientEventId?: string;
  /** The tap's own instant on the device, which is not the instant it arrives here. */
  occurredAt?: Date;
  /** When the copy the device was reading was saved — the staleness bound's other half. */
  offlineSnapshotSavedAt?: Date;
  /** The departure the desk or device saw the seat on; a seat moved since refuses the tap. */
  expectedTripId?: string;
};

/**
 * The refusals **only a queue can earn**, and the reason they are named as a
 * set: they answer a device reconciling minutes or hours after the tap, never
 * a staffer standing at the desk, so the counter's `?notice=` map deliberately
 * excludes them rather than carrying words nobody can reach. Naming them here
 * rather than spelling the exclusion at that call site is what keeps the
 * exhaustiveness the map does enforce — a *live* refusal added to either union
 * later is still a compile error there.
 *
 * `boarded` is the newest member and the one worth reading twice: it exists
 * because a queued retraction may arrive after the rail has put the diver on
 * the boat, and the live counter has no way to produce it — a staffer undoing
 * a check-in is looking at the person.
 */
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
      // Only set on `not_ready` — the caller needs it to link straight back to
      // the diver's Trip row (`trips/[id]#booking-<id>`), the same
      // rich-link pattern the manifest's `not_ready` refusal already uses.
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
