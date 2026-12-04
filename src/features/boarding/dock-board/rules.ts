import { departurePhase } from "@/lib/departure-clock";
import type { ReadinessStatus } from "@/lib/readiness";
import { hasReturned, hasSailed } from "@/lib/trips";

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
 * Where a departure is, by its schedule: `ahead` until its time, `boarding`
 * from then until it counts as sailed (`hasSailed`), `out` until it counts as
 * home (`hasReturned`), then `gone` from the board. A cancelled one says so
 * until it would have been home.
 */
export type BoardStage = "ahead" | "boarding" | "out" | "cancelled" | "gone";

export function boardDepartureStage(
  trip: { startsAt: Date; endsAt: Date; cancelled: boolean },
  now: Date,
): BoardStage {
  if (hasReturned(trip.endsAt, now)) return "gone";
  if (trip.cancelled) return "cancelled";
  if (hasSailed(trip.startsAt, now)) return "out";
  if (departurePhase(trip, now) === "due_out") return "boarding";
  return "ahead";
}
