import { hasReturned } from "@/lib/trips";

type BoatDeparture = { id: string; startsAt: Date; endsAt: Date };

/**
 * **Which of today's departures a tapped boat tag opens**: the earliest one
 * not yet home (`hasReturned`, an hour past its scheduled return), so the tag
 * at the helm follows the boat through a two-trip day; after the last one is
 * home, that last one, for the wrap-up. Null on a day this boat has no
 * departure.
 */
export function pickBoatDeparture<D extends BoatDeparture>(
  departures: readonly D[],
  now: Date,
): D | null {
  const inOrder = [...departures].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return inOrder.find((trip) => !hasReturned(trip.endsAt, now)) ?? inOrder.at(-1) ?? null;
}
