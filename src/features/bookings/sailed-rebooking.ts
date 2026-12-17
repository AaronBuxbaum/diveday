import { and, asc, eq, gt, inArray, ne } from "drizzle-orm";
import { departureOpenToDiver } from "@/db/bookings/interest-offers";
import type { AppDb } from "@/db/client";
import { bookings, includingRemoved, peopleWithRemoved, trips } from "@/db/schema/index";
import { tripPrimarySiteId } from "@/db/trips/trip-primary-site";
import { pagedUpcomingTripsWithCounts, seatHeld } from "@/db/trips/trips";
import { seatSailed } from "@/features/bookings/seat-sailed";
import { similarDepartures } from "@/lib/bookings/similar-departures";
import { DAY_MS, HOUR_MS } from "@/lib/time/clock";

/** The diver on the dock is the sale; a list a week old is a mailing list. */
export const REBOOK_WINDOW_MS = 24 * HOUR_MS;

const REBOOK_HORIZON_MS = 7 * DAY_MS;

const REBOOK_STEP = 4;

export type SailedRebooking =
  | { kind: "booked"; tripId: string; startsAt: Date }
  | { kind: "open"; tripId: string; title: string; startsAt: Date; seatsLeft: number };

/** Each seat's standing dock and after-dive results, keyed by booking id. */
export type SailedRollCall = {
  dock: ReadonlyMap<string, "boarded" | "not_boarded">;
  afterDive: ReadonlyMap<string, "boarded" | "missing_after_dive">;
};

/** Sailed (`seatSailed`) and, when counted after a dive, counted back aboard. A standing miss never wears a sales line. */
function cameBackAboard(bookingId: string, rollCall: SailedRollCall): boolean {
  const afterDive = rollCall.afterDive.get(bookingId);
  const sailed = seatSailed({
    noShow: false,
    dockResult: rollCall.dock.get(bookingId) ?? null,
    afterDiveResultStands: afterDive !== undefined,
  });
  return sailed && (afterDive === undefined || afterDive === "boarded");
}

export type SailedRebookingRow = { personId: string; personName: string; next: SailedRebooking };

/**
 * When the boat is home, the sailed list becomes the rebooking list. Per standing seat whose diver came back aboard: their soonest later seat here, else one bookable day (`departureOpenToDiver`, similar departures first), else nothing.
 * Only for `REBOOK_WINDOW_MS` from the earlier of the scheduled end and the crew's Home tap.
 */
export async function sailedRebooking(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    now: Date;
    rollCall: SailedRollCall;
    homeAt: Date | null;
  },
): Promise<Map<string, SailedRebookingRow>> {
  const { shopId, tripId, now, rollCall, homeAt } = input;
  const result = new Map<string, SailedRebookingRow>();
  const [trip] = await db
    .select({
      id: trips.id,
      endsAt: trips.endsAt,
      courseId: trips.courseId,
      diveSiteId: tripPrimarySiteId(trips),
    })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!trip) return result;
  const home = Math.min(trip.endsAt.getTime(), homeAt?.getTime() ?? Number.POSITIVE_INFINITY);
  const sinceHome = now.getTime() - home;
  if (sinceHome < 0 || sinceHome > REBOOK_WINDOW_MS) return result;

  const heldSeats = await db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      personName: peopleWithRemoved.fullName,
    })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId), seatHeld));
  const seats = heldSeats.filter((seat) => cameBackAboard(seat.bookingId, rollCall));
  if (seats.length === 0) return result;
  const personIds = [...new Set(seats.map((seat) => seat.personId))];

  const [later, board] = await Promise.all([
    db
      .selectDistinctOn([bookings.personId], {
        personId: bookings.personId,
        tripId: trips.id,
        startsAt: trips.startsAt,
      })
      .from(bookings)
      .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
      .where(
        and(
          eq(bookings.shopId, shopId),
          inArray(bookings.personId, personIds),
          seatHeld,
          ne(trips.id, tripId),
          ne(trips.status, "cancelled"),
          gt(trips.startsAt, now),
        ),
      )
      .orderBy(bookings.personId, asc(trips.startsAt), asc(trips.title), asc(trips.id)),
    pagedUpcomingTripsWithCounts(db, shopId, { now, limit: 50, hasSpace: true, publicOnly: true }),
  ]);
  const laterByPerson = new Map(later.map((row) => [row.personId, row]));

  // A day already under way is not one to offer.
  const horizon = now.getTime() + REBOOK_HORIZON_MS;
  const ahead = board.trips.filter(
    (candidate) =>
      candidate.id !== tripId &&
      candidate.startsAt > now &&
      candidate.startsAt.getTime() <= horizon,
  );
  const similar = similarDepartures({
    full: { tripId, courseId: trip.courseId, diveSiteId: trip.diveSiteId },
    candidates: ahead.map((candidate) => ({
      ...candidate,
      diveSiteId: candidate.diveSite?.id ?? null,
    })),
    limit: ahead.length,
  });
  const similarIds = new Set(similar.map((departure) => departure.tripId));
  const byId = new Map(ahead.map((candidate) => [candidate.id, candidate]));
  const ranked = [
    ...similar.flatMap((departure) => byId.get(departure.tripId) ?? []),
    ...ahead.filter((candidate) => !similarIds.has(candidate.id)),
  ];

  const openDayFor = new Map<string, SailedRebooking | null>();
  await Promise.all(
    personIds
      .filter((personId) => !laterByPerson.has(personId))
      .map(async (personId) => {
        for (let start = 0; start < ranked.length; start += REBOOK_STEP) {
          const step = ranked.slice(start, start + REBOOK_STEP);
          const open = await Promise.all(
            step.map((candidate) =>
              departureOpenToDiver(db, { shopId, tripId: candidate.id, personId, now }),
            ),
          );
          const index = open.indexOf(true);
          const found = index >= 0 ? step[index] : undefined;
          if (found) {
            openDayFor.set(personId, {
              kind: "open",
              tripId: found.id,
              title: found.title,
              startsAt: found.startsAt,
              seatsLeft: Math.max(0, found.sellableCapacity - found.booked),
            });
            return;
          }
        }
        openDayFor.set(personId, null);
      }),
  );

  for (const seat of seats) {
    const booked = laterByPerson.get(seat.personId);
    const next: SailedRebooking | null | undefined = booked
      ? { kind: "booked", tripId: booked.tripId, startsAt: booked.startsAt }
      : openDayFor.get(seat.personId);
    if (next) {
      result.set(seat.bookingId, { personId: seat.personId, personName: seat.personName, next });
    }
  }
  return result;
}
