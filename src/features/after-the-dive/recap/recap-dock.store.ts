import {
  departureRollCallTakenTripIds,
  listAfterDiveRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import type { AppDb, DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { tripsWithSomebodyMissing } from "@/features/boarding/roll-call-gaps";
import { leftAtTheDock } from "@/features/bookings/seat-ladder";
import { nowDate } from "@/lib/time/clock";

/**
 * A standing dock `not_boarded` with no after-dive `boarded`, or a seat never counted on a departure
 * whose roll call was taken, read through the manifest's own readers. `/ready` asks this too, so the two links never disagree about whether there was a day.
 * A departure with no roll call at all is never in the set.
 */
export async function bookingsLeftAtTheDock(
  db: DbExecutor,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
): Promise<Set<string>> {
  return leftAtTheDockOf(await readDockEvidence(db, candidates));
}

export function leftAtTheDockOf(evidence: DockEvidence): Set<string> {
  return new Set([...evidence.notBoarded, ...evidence.neverCounted]);
}

/** A departure with no roll call at all answers null and not uncounted. */
export function dockWordForSeat(
  evidence: DockEvidence,
  bookingId: string,
): { departure: "boarded" | "not_boarded" | null; uncounted: boolean } {
  const departure = evidence.notBoarded.has(bookingId)
    ? "not_boarded"
    : evidence.boarded.has(bookingId)
      ? "boarded"
      : null;
  return { departure, uncounted: evidence.neverCounted.has(bookingId) };
}

export type DockEvidence = {
  notBoarded: Set<string>;
  neverCounted: Set<string>;
  boarded: Set<string>;
};

export async function readDockEvidence(
  db: DbExecutor,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
): Promise<DockEvidence> {
  const bookingsByShop = new Map<string, Map<string, Set<string>>>();
  for (const { shop, trip, booking } of candidates) {
    const byTrip = bookingsByShop.get(shop.id) ?? new Map<string, Set<string>>();
    const ids = byTrip.get(trip.id) ?? new Set<string>();
    ids.add(booking.id);
    byTrip.set(trip.id, ids);
    bookingsByShop.set(shop.id, byTrip);
  }
  const notBoarded = new Set<string>();
  const neverCounted = new Set<string>();
  const boarded = new Set<string>();
  // One shop at a time: the readers may share a transaction's single client.
  for (const [shopId, byTrip] of bookingsByShop) {
    const tripIds = [...byTrip.keys()];
    const [departure, afterDive, taken] = await queryAll(db, [
      () => listDepartureRollCallByTrip(db, shopId, tripIds),
      () => listAfterDiveRollCallByTrip(db, shopId, tripIds),
      () => departureRollCallTakenTripIds(db, shopId, tripIds),
    ]);
    for (const [tripId, states] of departure) {
      const afterDiveHere = afterDive.get(tripId);
      for (const [bookingId, state] of states) {
        // Only an after-dive `boarded` puts a dock `not_boarded` diver on a boat.
        const countedAboardAfterDive = afterDiveHere?.get(bookingId) === "boarded";
        if (leftAtTheDock({ dockResult: state, countedAboardAfterDive })) notBoarded.add(bookingId);
        else boarded.add(bookingId);
      }
    }
    for (const [tripId, ids] of byTrip) {
      if (!taken.has(tripId)) continue;
      for (const bookingId of ids) {
        if (!departure.get(tripId)?.has(bookingId) && !afterDive.get(tripId)?.has(bookingId)) {
          neverCounted.add(bookingId);
        }
      }
    }
  }
  return { notBoarded, neverCounted, boarded };
}

/**
 * While anyone on a departure has an after-dive `not_boarded` standing (`tripsWithSomebodyMissing`),
 * every recap on it waits: a real incident's "welcome back" could reach a family's inbox. Nothing
 * is recorded as skipped, so a corrected word lets the recap go as before.
 */
export async function bookingsWaitingOnAMissingPerson(
  db: AppDb,
  candidates: readonly {
    booking: { id: string };
    shop: { id: string };
    trip: { id: string };
  }[],
  now: Date = nowDate(),
): Promise<Set<string>> {
  const tripIdsByShop = new Map<string, Set<string>>();
  for (const { shop, trip } of candidates) {
    const tripIds = tripIdsByShop.get(shop.id) ?? new Set<string>();
    tripIds.add(trip.id);
    tripIdsByShop.set(shop.id, tripIds);
  }
  const alarmed = new Set<string>();
  // One shop at a time: the reader is tenant-scoped.
  for (const [shopId, tripIds] of tripIdsByShop) {
    for (const tripId of await tripsWithSomebodyMissing(db, shopId, [...tripIds], now)) {
      alarmed.add(tripId);
    }
  }
  return new Set(
    candidates.filter(({ trip }) => alarmed.has(trip.id)).map(({ booking }) => booking.id),
  );
}
