import type { TripChangeEvent } from "@/db/trips/trip-change-events";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * **What changed, on the page that sells the seat**. To a visitor who has not booked nothing
 * changed: the page already shows the current meeting point, and a "What changed" card on a page
 * meant to invite reads as trouble.
 */
export function publicChangeEvents(
  events: readonly TripChangeEvent[],
  booked: boolean,
  startsAt: Date,
): readonly TripChangeEvent[] {
  if (booked) return events;
  const from = startsAt.getTime() - DAY_MS;
  return events.filter((event) => event.occurredAt.getTime() >= from);
}
