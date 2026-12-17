import { seatSailed } from "@/features/bookings/seat-sailed";
import { nowDate } from "@/lib/time/clock";
import { recapIsDue } from "@/lib/trips/departure-clock";
import { hasReturned } from "@/lib/trips/trips";

/**
 * The seat ladder: one reading of where a seat stands on the day, read from records written elsewhere (arrival events, `roll_call_events`, `no_show`).
 * Arrival never reads as aboard (ADR 20260907-the-counter-survives-offline, decision 4): only a crew count puts a seat on `out`.
 * Rungs, strongest first:
 * - `missing`: recorded not back after a dive and not counted since (`listUnaccountedForByTrip`); a question about a person in the water.
 * - `out`: counted on the boat at some checkpoint. Not "back": no rung says back.
 * - `ashore`: dock `not_boarded`, no after-dive word since.
 * - `released`: the desk's `no_show`, unless a crew count says otherwise.
 * - `arrived`: seen at the desk, not counted at the rail.
 * - `booked`: nothing said yet.
 * `rung` is evidence. `countsAsSailed` is `seatSailed`'s rule and presumes an unspoken seat sailed; read it only after `sailingUnsaid`. The dock's word wins it, so a chase-boat diver is `out` but not sailed.
 * Cancellation is decided by the caller first. Words-free.
 */
export type SeatRung = "booked" | "arrived" | "released" | "ashore" | "out" | "missing";

type SeatEvidence = "none" | "desk_arrival" | "desk_release" | "dock" | "after_dive";

/** The newest `departure` row, or null (`departureRollCallForBooking`). */
export type DepartureRollCall = "boarded" | "not_boarded" | null;

export interface SeatRecords {
  noShow: boolean;
  /** `latestArrival` over the arrival trail, never `bookings.status`. */
  arrived: boolean;
  dockResult: DepartureRollCall;
  /** Either word stands at any after-dive checkpoint. */
  afterDiveResultStands: boolean;
  missingAfterDive: boolean;
}

export interface SeatLadder {
  rung: SeatRung;
  evidence: SeatEvidence;
  /** Presumes a seat nobody spoke for sailed. Ask `sailingUnsaid` first. */
  countsAsSailed: boolean;
}

export function readSeatLadder(records: SeatRecords): SeatLadder {
  const { noShow, arrived, dockResult, afterDiveResultStands, missingAfterDive } = records;
  const countsAsSailed = seatSailed({ noShow, dockResult, afterDiveResultStands });
  if (missingAfterDive) return { rung: "missing", evidence: "after_dive", countsAsSailed };
  if (dockResult === "boarded") return { rung: "out", evidence: "dock", countsAsSailed };
  if (afterDiveResultStands) return { rung: "out", evidence: "after_dive", countsAsSailed };
  if (dockResult === "not_boarded") return { rung: "ashore", evidence: "dock", countsAsSailed };
  if (noShow) return { rung: "released", evidence: "desk_release", countsAsSailed };
  if (arrived) return { rung: "arrived", evidence: "desk_arrival", countsAsSailed };
  return { rung: "booked", evidence: "none", countsAsSailed };
}

/** No crew count, no desk release: filed as "Not counted at the dock" or "No roll call taken", never sailed or not. An arrival does not change that. */
export function sailingUnsaid(ladder: SeatLadder): boolean {
  return ladder.rung === "booked" || ladder.rung === "arrived";
}

/**
 * The diver dived: turns the thread page to its after-state (ADR 20260827-the-divers-thread, decision 4).
 * Not on `no_show` or the clock alone: the no-show mark is discretionary desk work, not a record of the dock.
 * - `not_boarded` never sees the afterglow.
 * - `boarded` opens it at the buffer.
 * - Uncounted on a departure whose roll call was taken stays shut.
 * - No roll call at all waits for the recap floor (`recapIsDue`).
 * Takes no arrival, and reads the dock word, not the rung. Blind to cancellation, which the page decides first.
 */
export function isAfterTheDive(input: {
  endsAt: Date;
  boarded?: DepartureRollCall;
  /** A crew that counted everyone else and never tapped this diver said nothing about them, so the clock may not. False with no roll call at all. */
  uncountedAtRollCall?: boolean;
  now?: Date;
}): boolean {
  if (input.boarded === "not_boarded") return false;
  const now = input.now ?? nowDate();
  if (input.boarded === "boarded") return hasReturned(input.endsAt, now);
  if (input.uncountedAtRollCall) return false;
  return recapIsDue(input.endsAt, now);
}

/** Dock `not_boarded`, then a crew count put them on a boat: not sailed (`countsAsSailed`), but dived (`out`). */
export function joinedAtADiveSite(ladder: SeatLadder, dockResult: DepartureRollCall): boolean {
  return dockResult === "not_boarded" && ladder.rung === "out";
}

/** Dock `not_boarded` and no after-dive `boarded` since (`bookingsLeftAtTheDock`). Not the rung: a chase-boat diver later missing is on the water. */
export function leftAtTheDock(input: {
  dockResult: DepartureRollCall;
  countedAboardAfterDive: boolean;
}): boolean {
  return input.dockResult === "not_boarded" && !input.countedAboardAfterDive;
}
