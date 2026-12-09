import { hasReturned } from "@/lib/trips/trips";

type BoatDeparture = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  /**
   * Someone may still be in the water or the crew says the boat is at sea: an
   * after-dive count still open, a seat recorded not back aboard, or an
   * Underway, Surface or Heading in tap that still speaks.
   */
  stillOut: boolean;
};

/**
 * **Which of today's departures a tapped boat tag opens**: first the earliest
 * one still out (`stillOut`), whatever the clock says, so a late boat's count
 * is never one tap away behind the afternoon's dock list; else the earliest
 * one not yet home (`hasReturned`, an hour past its scheduled return), so the tag
 * at the helm follows the boat through a two-trip day; after the last one is
 * home, that last one, for the wrap-up. Null on a day this boat has no
 * departure.
 */
export function pickBoatDeparture<D extends BoatDeparture>(
  departures: readonly D[],
  now: Date,
): D | null {
  const inOrder = [...departures].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const out = inOrder.find((trip) => trip.stillOut);
  if (out) return out;
  return inOrder.find((trip) => !hasReturned(trip.endsAt, now)) ?? inOrder.at(-1) ?? null;
}
