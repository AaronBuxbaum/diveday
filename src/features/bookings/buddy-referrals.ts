import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { bookingReferrals, bookings, people, shops, trips } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { bookingIdFromBuddyReferral } from "@/features/bookings/buddy-tokens";

/**
 * Resolve a buddy id that arrived with a booking, and count those seats (ADR 20260908-one-hand, decision 6, lever W).
 * Ignoring junk is the contract: a bad id books an unreferred seat and writes no row.
 */

/** The id must verify, be this shop's seat, and not be this diver's own link: people are compared, not bookings, so a regular tapping their own recap link is not a friend. */
export async function resolveBuddyReferral(
  tx: DbExecutor,
  input: { shopId: string; referralId: string | null | undefined; bookingId: string },
): Promise<string | null> {
  const referredByBookingId = bookingIdFromBuddyReferral(input.referralId);
  if (!referredByBookingId || referredByBookingId === input.bookingId) return null;
  const [row] = await tx
    .select({ id: bookings.id, personId: bookings.personId })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    // Switched off: an old link still books, counting for no one.
    .innerJoin(shops, and(eq(shops.id, bookings.shopId), eq(shops.buddyLinksEnabled, true)))
    .where(and(eq(bookings.id, referredByBookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!row) return null;
  // The same person, not merely the same seat.
  const [self] = await tx
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (self && self.personId === row.personId) return null;
  return row.id;
}

/** Best-effort, after the seat commits: a failure costs a count, never a booking. */
export async function recordBuddyReferral(
  tx: DbExecutor,
  input: { shopId: string; bookingId: string; referredByBookingId: string },
): Promise<void> {
  await tx
    .insert(bookingReferrals)
    .values({
      shopId: input.shopId,
      bookingId: input.bookingId,
      referredByBookingId: input.referredByBookingId,
    })
    // A retried or reactivated booking keeps the first link.
    .onConflictDoNothing({ target: bookingReferrals.bookingId });
}

/** On Reports' basis: active bookings on this month's live departures. */
export async function buddyReferredSeatsForWindow(
  db: DbExecutor,
  shopId: string,
  windowStart: Date,
  windowEnd: Date,
): Promise<number> {
  const [row] = await db
    .select({ seats: sql<number>`count(*)` })
    .from(bookingReferrals)
    .innerJoin(bookings, eq(bookings.id, bookingReferrals.bookingId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    // Switched off, the shop's buddy counts read as none; every referral is kept.
    .innerJoin(shops, and(eq(shops.id, bookingReferrals.shopId), eq(shops.buddyLinksEnabled, true)))
    .where(
      and(
        eq(bookingReferrals.shopId, shopId),
        sql`${trips.startsAt} >= ${windowStart} and ${trips.startsAt} < ${windowEnd}`,
        seatNotCancelled,
      ),
    );
  return Number(row?.seats ?? 0);
}

/** Distinct people, not seats: a friend back three times was brought once. */
export async function friendsBroughtBy(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<number> {
  const referrer = alias(bookings, "referrer");
  const [row] = await db
    .select({ friends: sql<number>`count(distinct ${bookings.personId})` })
    .from(bookingReferrals)
    .innerJoin(referrer, eq(referrer.id, bookingReferrals.referredByBookingId))
    .innerJoin(bookings, eq(bookings.id, bookingReferrals.bookingId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    // Switched off, the shop's buddy counts read as none; every referral is kept.
    .innerJoin(shops, and(eq(shops.id, bookingReferrals.shopId), eq(shops.buddyLinksEnabled, true)))
    .where(
      and(
        eq(bookingReferrals.shopId, shopId),
        // Every joined row scoped to this shop, not only the referral.
        eq(referrer.shopId, shopId),
        eq(bookings.shopId, shopId),
        eq(trips.shopId, shopId),
        eq(referrer.personId, personId),
        ne(bookings.personId, personId),
        seatNotCancelled,
      ),
    );
  return Number(row?.friends ?? 0);
}

export type BuddyReferrer = { personId: string; fullName: string; friends: number };

/** The referrer is the shop's own diver, so naming them to staff is safe; erased or removed people are left out. */
export async function buddyReferrersForWindow(
  db: DbExecutor,
  shopId: string,
  windowStart: Date,
  windowEnd: Date,
  limit = 3,
): Promise<BuddyReferrer[]> {
  // DISTINCT keeps friend identity and the history joins out of the name aggregate.
  const eligibleFriends = db
    .selectDistinct({
      referredByBookingId: bookingReferrals.referredByBookingId,
      personId: bookings.personId,
    })
    .from(bookingReferrals)
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingReferrals.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .innerJoin(shops, and(eq(shops.id, bookingReferrals.shopId), eq(shops.buddyLinksEnabled, true)))
    .where(
      and(
        eq(bookingReferrals.shopId, shopId),
        sql`${trips.startsAt} >= ${windowStart} and ${trips.startsAt} < ${windowEnd}`,
        seatNotCancelled,
      ),
    )
    .as("eligible_buddy_friends");
  const referrer = alias(bookings, "referrer");
  const friends = sql<number>`count(distinct ${eligibleFriends.personId})`.mapWith(Number);
  return db
    .select({ personId: people.id, fullName: people.fullName, friends })
    .from(eligibleFriends)
    .innerJoin(
      referrer,
      and(eq(referrer.id, eligibleFriends.referredByBookingId), eq(referrer.shopId, shopId)),
    )
    .innerJoin(people, and(eq(people.id, referrer.personId), eq(people.shopId, shopId)))
    .where(and(ne(eligibleFriends.personId, referrer.personId), isNull(people.anonymizedAt)))
    .groupBy(people.id, people.fullName)
    .orderBy(desc(friends), asc(people.fullName))
    .limit(limit);
}
