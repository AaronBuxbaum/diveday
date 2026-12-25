import { and, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookingCapabilities,
  bookings,
  includingDeleted,
  people,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { type CapabilityPurpose, rowMatchingToken } from "./booking-capabilities";

/**
 * Resolves a token even if revoked, only to render the post-cancellation refund notice; never authorizes.
 * The tag must still match a real, scoped, unexpired row for this purpose.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function resolveRevokedBookingCapability(
  db: DbExecutor,
  input: { token: string; purpose: CapabilityPurpose; now?: Date },
): Promise<{ shopId: string; bookingId: string } | null> {
  const now = input.now ?? nowDate();
  const matches = rowMatchingToken(input.token, input.purpose);
  if (!matches) return null;
  const [row] = await db
    .select({ shopId: bookingCapabilities.shopId, bookingId: bookingCapabilities.bookingId })
    .from(bookingCapabilities)
    .where(and(matches, gt(bookingCapabilities.expiresAt, now)))
    .limit(1);
  return row ?? null;
}

/** A cancelled organizer keeps only its ledger: only a link revoked by this exact hold expiry qualifies. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function resolveExpiredGroupHoldOrganizer(
  db: DbExecutor,
  input: { token: string; now?: Date },
): Promise<{ bookingId: string; shopId: string } | null> {
  const matches = rowMatchingToken(input.token, "readiness");
  if (!matches) return null;
  const [row] = await db
    .select({ bookingId: bookings.id, shopId: bookings.shopId })
    .from(bookingCapabilities)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, bookingCapabilities.bookingId),
        eq(bookings.shopId, bookingCapabilities.shopId),
      ),
    )
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .where(
      and(
        matches,
        gt(bookingCapabilities.expiresAt, input.now ?? nowDate()),
        eq(bookings.status, "cancelled"),
        isNotNull(bookings.groupHoldExpiredAt),
        eq(bookingCapabilities.revokedAt, bookings.groupHoldExpiredAt),
        isNull(people.anonymizedAt),
        isNull(people.mergedIntoPersonId),
        eq(trips.status, "scheduled"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Which shop a dead link belonged to, and nothing else: expiry and revocation relaxed so `/ready` can name the
 * shop. It authorizes and reads nothing; the tag must still match a row issued for this purpose.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function staleBookingCapabilityForToken(
  db: DbExecutor,
  input: { token: string; purpose: CapabilityPurpose },
): Promise<{ shopId: string } | null> {
  const matches = rowMatchingToken(input.token, input.purpose);
  if (!matches) return null;
  const [row] = await db
    // `shopId` only: a `bookingId` here would invite a booking read through an expired token.
    .select({ shopId: bookingCapabilities.shopId })
    .from(bookingCapabilities)
    .where(matches)
    .limit(1);
  return row ?? null;
}

/** A dead claim link's shop and what became of its seat; no id, nothing about a person. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function staleClaimSeat(
  db: DbExecutor,
  token: string,
): Promise<{
  shop: Pick<typeof shops.$inferSelect, "name" | "contactEmail" | "contactPhone" | "defaultLocale">;
  seat: Pick<typeof bookings.$inferSelect, "status" | "claimedAt">;
  trip: Pick<typeof tripsWithDeleted.$inferSelect, "status" | "startsAt" | "deletedAt">;
} | null> {
  const matches = rowMatchingToken(token, "claim");
  if (!matches) return null;
  const [row] = await db
    .select({
      shop: {
        name: shops.name,
        contactEmail: shops.contactEmail,
        contactPhone: shops.contactPhone,
        defaultLocale: shops.defaultLocale,
      },
      seat: { status: bookings.status, claimedAt: bookings.claimedAt },
      trip: {
        status: tripsWithDeleted.status,
        startsAt: tripsWithDeleted.startsAt,
        deletedAt: tripsWithDeleted.deletedAt,
      },
    })
    .from(bookingCapabilities)
    .innerJoin(shops, eq(shops.id, bookingCapabilities.shopId))
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, bookingCapabilities.bookingId),
        eq(bookings.shopId, bookingCapabilities.shopId),
      ),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
    )
    .where(matches)
    .limit(1);
  return row ?? null;
}

/**
 * The booking behind a dead readiness link, for the rescue only: it keys the rate limit and goes to
 * `issueBookingCapability`; nothing read reaches a page. Dead links only, or any live URL could spend the
 * owner's rescue budget.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function staleReadinessBookingForResend(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<{ shopId: string; bookingId: string } | null> {
  const matches = rowMatchingToken(token, "readiness");
  if (!matches) return null;
  const [row] = await db
    .select({
      shopId: bookingCapabilities.shopId,
      bookingId: bookingCapabilities.bookingId,
    })
    .from(bookingCapabilities)
    .where(
      and(
        matches,
        or(isNotNull(bookingCapabilities.revokedAt), lte(bookingCapabilities.expiresAt, now)),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Whether the booking holds a delivered, unrevoked, unexpired readiness row: stops a dead URL driving a delivery
 * on the live one. Callers must first establish the booking and trip are live (a cancelled trip's rows do not work).
 */
export async function hasLiveDeliveredReadinessLink(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  const [row] = await db
    .select({ id: bookingCapabilities.id })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.shopId, input.shopId),
        eq(bookingCapabilities.bookingId, input.bookingId),
        eq(bookingCapabilities.purpose, "readiness"),
        eq(bookingCapabilities.delivered, true),
        isNull(bookingCapabilities.revokedAt),
        gt(bookingCapabilities.expiresAt, now),
      ),
    )
    .limit(1);
  return Boolean(row);
}
