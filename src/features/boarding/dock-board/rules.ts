import type { ReadinessStatus } from "@/lib/boarding/readiness";
import {
  boatStageOf,
  departureSailed,
  type MeetingWindow,
  tripPhaseOf,
} from "@/lib/trips/trip-phase";
import type { TripStage } from "@/lib/trips/trip-stages";
import { hasReturned } from "@/lib/trips/trips";

/**
 * **The Dock Board** (glossary): today's departures on a lobby screen, for the
 * diver who walks in asking which boat is theirs. It is read by anyone in the
 * room, so it says as little about a person as will still find them a boat:
 * a first name and a last initial, and one mark, ready or see the desk. Never
 * the reason; the desk has that.
 */

/** A person as the board shows them: "Rob K.". A one-word name stays whole. */
export function boardName(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const [first] = words;
  if (!first) return "";
  if (words.length === 1) return first;
  const [initial] = Array.from(words.at(-1) ?? "");
  return `${first} ${(initial ?? "").toLocaleUpperCase()}.`;
}

export type BoardMark = "ready" | "see_desk";

/** `id` is the seat's, for a stable list key; it is never drawn. */
export type BoardPerson = { id: string; name: string; mark: BoardMark };

/** One departure's names and marks, by the name shown, with the two counts. */
export function boardRoster(
  seats: readonly { id: string; fullName: string; status: ReadinessStatus }[],
): {
  people: BoardPerson[];
  ready: number;
  seeDesk: number;
} {
  const people = seats
    .map(
      (seat): BoardPerson => ({
        id: seat.id,
        name: boardName(seat.fullName),
        mark: seat.status === "ready" ? "ready" : "see_desk",
      }),
    )
    .filter((person) => person.name !== "")
    .sort((a, b) => a.name.localeCompare(b.name));
  const ready = people.filter((person) => person.mark === "ready").length;
  return { people, ready, seeDesk: people.length - ready };
}

/**
 * Where a departure is, as the board says it. The crew's own tap decides it
 * (`boatStageOf`, `departureSailed` in `trip-phase.ts`), never the clock alone:
 *
 * - `boarding` only while the crew's Boarding tap speaks;
 * - `out` on an at-sea tap, or once the departure counts as sailed (a Boarding
 *   nobody followed up yields to the clock after the hour of grace);
 * - `held` while the crew has the departure on a conditions hold, over
 *   scheduled and boarding but never over a boat already out;
 * - `scheduled` otherwise, through the hour of grace;
 * - `gone` once it is back (the crew's final Home, or the hour past its
 *   return), or once today's meeting of a multi-day run is over;
 * - `cancelled` until a cancelled departure would have been home.
 */
export type BoardStage = "scheduled" | "boarding" | "held" | "out" | "cancelled" | "gone";

export type BoardStageInput = {
  /** The whole run's window; a multi-day run brings its `meetingWindows`. */
  startsAt: Date;
  endsAt: Date;
  cancelled: boolean;
  /** The crew's conditions hold on the departure. */
  held: boolean;
  /** The crew's latest tap on the manifest, whatever its age. */
  tap: { stage: TripStage; recordedAt: Date } | null;
  meetingWindows?: readonly MeetingWindow[];
  timeZone: string;
};

export function boardDepartureStage(trip: BoardStageInput, now: Date): BoardStage {
  if (trip.cancelled) return hasReturned(trip.endsAt, now) ? "gone" : "cancelled";
  const reading = {
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    now,
    timeZone: trip.timeZone,
    stage: trip.tap,
    cancelled: false,
    meetingWindows: trip.meetingWindows,
  };
  const phase = tripPhaseOf(reading);
  // Prep on the board's own day is a multi-day run whose meeting today is over.
  if (phase === "back" || phase === "prep") return "gone";
  if (departureSailed(reading)) return "out";
  if (trip.held) return "held";
  if (boatStageOf(reading)?.stage === "boarding") return "boarding";
  return "scheduled";
}

/** Names stay on the wall until the boat has sailed: someone may still be looking for it. */
export function boardNamesShown(stage: BoardStage): boolean {
  return stage === "scheduled" || stage === "boarding" || stage === "held";
}
