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
 * The Dock Board: today's departures on a lobby screen read by anyone in the room, so a person is a
 * first name, a last initial and one mark. Never the reason.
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

type BoardMark = "ready" | "see_desk";

export type BoardPerson = { id: string; name: string; mark: BoardMark };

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
 * Where a departure is, decided by the crew's own tap (`boatStageOf`, `departureSailed`), never the
 * clock alone; `held` never covers a boat already out.
 */
export type BoardStage = "scheduled" | "boarding" | "held" | "out" | "cancelled" | "gone";

export type BoardStageInput = {
  startsAt: Date;
  endsAt: Date;
  cancelled: boolean;
  held: boolean;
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
