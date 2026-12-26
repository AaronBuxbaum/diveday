import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { deliverSeatOffer, invitableSeats } from "@/db/bookings/interest-offers";
import type { AppDb, DbExecutor } from "@/db/client";
import { freshEachTurn, unshownOrder } from "@/db/platform/query-helpers";
import { bookings, interests, shops, trips, tripsWithDeleted } from "@/db/schema/index";
import { notRehearsal, seatNotCancelled } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * The wait list rolls forward (ADR 20260813-wait-list-is-a-lead-list). Interests are copied, not moved: the original is the record (`parent_interest_id`), the unique (trip, person) index makes reruns no-ops, and a copy keeps the first-asked time. Seated people are skipped; nothing ranks anyone.
 * Cold invitations (`asked_by = 'shop'`) stay. A date request's child is not a wait list: it neither travels nor is invited, since nothing checked the asker fits the next date.
 */

const requestParent = alias(interests, "request_parent");

function notADateRequest(db: DbExecutor) {
  return notExists(
    db
      .select({ id: requestParent.id })
      .from(requestParent)
      .where(
        and(eq(requestParent.id, interests.parentInterestId), eq(requestParent.scope, "date")),
      ),
  );
}

async function copyInterests(
  db: DbExecutor,
  input: { shopId: string; fromTripId: string; toTripId: string; uninvitedOnly: boolean },
): Promise<string[]> {
  const waiting = await db
    .select({
      id: interests.id,
      personId: interests.personId,
      askedAt: interests.askedAt,
      partySize: interests.partySize,
    })
    .from(interests)
    .where(
      and(
        eq(interests.shopId, input.shopId),
        eq(interests.scope, "departure"),
        eq(interests.tripId, input.fromTripId),
        eq(interests.askedBy, "diver"),
        isNotNull(interests.personId),
        notADateRequest(db),
        input.uninvitedOnly ? isNull(interests.offeredAt) : undefined,
      ),
    )
    .orderBy(...unshownOrder(asc(interests.askedAt), asc(interests.id)));
  if (waiting.length === 0) return [];
  const seated = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.toTripId),
        seatNotCancelled,
        inArray(
          bookings.personId,
          waiting.flatMap((interest) => (interest.personId ? [interest.personId] : [])),
        ),
      ),
    );
  const onBoard = new Set(seated.map((row) => row.personId));
  const fresh = waiting.filter((interest) => !interest.personId || !onBoard.has(interest.personId));
  if (fresh.length === 0) return [];
  const inserted = await db
    .insert(interests)
    .values(
      fresh.map((interest) => ({
        shopId: input.shopId,
        scope: "departure" as const,
        askedBy: "diver" as const,
        tripId: input.toTripId,
        personId: interest.personId,
        parentInterestId: interest.id,
        askedAt: interest.askedAt,
        // A party travels whole (ADR 20260719-trip-waitlist, amended).
        partySize: interest.partySize,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: interests.id });
  return inserted.map((row) => row.id);
}

/** Scheduled, not a rehearsal, not on a conditions hold (`tripTakesSeatFrom` in `./bookings.ts`). */
function takesSeats(shopId: string) {
  return and(
    eq(tripsWithDeleted.shopId, shopId),
    notRehearsal(tripsWithDeleted),
    eq(tripsWithDeleted.status, "scheduled"),
    eq(tripsWithDeleted.conditionsHold, false),
  );
}

async function openDeparture(db: DbExecutor, shopId: string, tripId: string, now: Date) {
  const [trip] = await db
    .select()
    .from(tripsWithDeleted)
    .where(
      and(eq(tripsWithDeleted.id, tripId), isNull(tripsWithDeleted.deletedAt), takesSeats(shopId)),
    )
    .limit(1);
  return trip && !hasSailed(trip.startsAt, now) ? trip : null;
}

function seatedOn(tripId: string) {
  return and(
    eq(bookings.tripId, tripId),
    eq(bookings.personId, interests.personId),
    seatNotCancelled,
  );
}

export type CarryInterestsOutcome =
  | { ok: true; carried: number }
  | { ok: false; reason: "not_found" | "target_unavailable" };

/** "Carry the wait list" from the demand banner: staff choose the departure, and nobody is messaged until staff invite. */
export async function carryInterests(
  db: DbExecutor,
  input: { shopId: string; fromTripId: string; toTripId: string; now?: Date },
): Promise<CarryInterestsOutcome> {
  const now = input.now ?? nowDate();
  if (input.fromTripId === input.toTripId) return { ok: false, reason: "target_unavailable" };
  const [from] = await db
    .select({ courseId: trips.courseId })
    .from(trips)
    .where(and(eq(trips.id, input.fromTripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!from) return { ok: false, reason: "not_found" };
  const to = await openDeparture(db, input.shopId, input.toTripId, now);
  // A course interest waited for that course; a dive interest for a dive.
  if (!to || (to.courseId ?? null) !== (from.courseId ?? null)) {
    return { ok: false, reason: "target_unavailable" };
  }
  const carried = await copyInterests(db, { ...input, uninvitedOnly: false });
  return { ok: true, carried: carried.length };
}

export type SeriesInterestRoll = { rolled: number; invited: number };

const ROLL_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

/** A series date sails with uninvited interests: they roll to the run's next date that takes a seat. While it has uninvited seats, the wait-list invite goes out in asking order (`deliverSeatOffer`). An interest staff already invited stays. */
export async function rollSailedSeriesInterests(
  db: AppDb,
  now: Date = nowDate(),
): Promise<SeriesInterestRoll> {
  const outcome: SeriesInterestRoll = { rolled: 0, invited: 0 };
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const sailed = await db
    .selectDistinct({
      tripId: trips.id,
      shopId: trips.shopId,
      seriesId: trips.seriesId,
      startsAt: trips.startsAt,
      shopSlug: shops.slug,
      waitlistOn: shops.waitlistEnabled,
    })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .innerJoin(
      interests,
      and(
        eq(interests.scope, "departure"),
        eq(interests.tripId, trips.id),
        eq(interests.shopId, trips.shopId),
        eq(interests.askedBy, "diver"),
        isNull(interests.offeredAt),
        notADateRequest(db),
      ),
    )
    .where(
      and(
        isNotNull(trips.seriesId),
        notRehearsal(trips),
        lte(trips.startsAt, sailedBy),
        gt(trips.startsAt, new Date(now.getTime() - ROLL_LOOKBACK_MS)),
      ),
    );
  for (const row of sailed) {
    if (!row.seriesId) continue;
    const [next] = await freshEachTurn(
      db
        .select()
        .from(tripsWithDeleted)
        .where(
          and(
            isNull(tripsWithDeleted.deletedAt),
            takesSeats(row.shopId),
            // The invite links the public page: a private date is never the next one.
            eq(tripsWithDeleted.isPrivate, false),
            eq(tripsWithDeleted.seriesId, row.seriesId),
            gt(tripsWithDeleted.startsAt, now),
          ),
        )
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(1),
    );
    if (!next) continue;
    const interestIds = await copyInterests(db, {
      shopId: row.shopId,
      fromTripId: row.tripId,
      toTripId: next.id,
      uninvitedOnly: true,
    });
    outcome.rolled += interestIds.length;
    if (interestIds.length === 0) continue;
    // With the wait list off, interests still move but no offer goes out.
    if (!row.waitlistOn) continue;
    // A rolled interest keeps its first-asked time, so it takes its place in the line, never the front.
    let open = await invitableSeats(db, next);
    if (open <= 0) continue;
    const queue = await freshEachTurn(
      db
        .select({ id: interests.id, partySize: interests.partySize })
        .from(interests)
        .where(
          and(
            eq(interests.shopId, row.shopId),
            eq(interests.scope, "departure"),
            eq(interests.tripId, next.id),
            eq(interests.askedBy, "diver"),
            isNull(interests.offeredAt),
            notADateRequest(db),
            notExists(db.select({ id: bookings.id }).from(bookings).where(seatedOn(next.id))),
          ),
        )
        .orderBy(...unshownOrder(asc(interests.askedAt), asc(interests.id))),
    );
    // Only a whole party is invited; a smaller interest behind may still fit (ADR 20260813).
    for (const interest of queue) {
      if (open <= 0) break;
      const party = interest.partySize ?? 1;
      if (party > open) continue;
      await deliverSeatOffer(db, {
        shopId: row.shopId,
        shopSlug: row.shopSlug,
        tripId: next.id,
        interestId: interest.id,
        now,
        sailedStartsAt: row.startsAt,
      });
      // Stamped either way, holding the party's seats until taken or stale.
      outcome.invited += 1;
      open -= party;
    }
  }
  return outcome;
}
