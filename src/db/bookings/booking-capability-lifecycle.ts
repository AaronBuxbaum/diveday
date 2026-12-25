import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingCapabilities, bookings } from "@/db/schema";
import { capabilityExpiryFor } from "@/lib/bookings/booking-capabilities";
import { nowDate } from "@/lib/time/clock";
import { type CapabilityPurpose, rowMatchingToken } from "./booking-capabilities";

/** Spend a one-use handoff link; idempotent. */
export async function consumeBookingCapability(
  db: DbExecutor,
  input: { shopId: string; token: string; purpose: CapabilityPurpose; now?: Date },
): Promise<void> {
  const matches = rowMatchingToken(input.token, input.purpose);
  if (!matches) return;
  await db
    .update(bookingCapabilities)
    .set({ revokedAt: input.now ?? nowDate() })
    .where(
      and(
        matches,
        eq(bookingCapabilities.shopId, input.shopId),
        isNull(bookingCapabilities.revokedAt),
      ),
    );
}

/** Share-lock the booking's row this token names, so a revoke cannot land between check and write. */
export async function lockBookingCapabilityForToken(
  tx: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    token: string;
    purposes: readonly CapabilityPurpose[];
  },
): Promise<boolean> {
  const matches = input.purposes.flatMap((purpose) => {
    const match = rowMatchingToken(input.token, purpose);
    return match ? [match] : [];
  });
  if (matches.length === 0) return false;
  const [bearer] = await tx
    .select({ id: bookingCapabilities.id })
    .from(bookingCapabilities)
    .where(
      and(
        or(...matches),
        eq(bookingCapabilities.shopId, input.shopId),
        eq(bookingCapabilities.bookingId, input.bookingId),
      ),
    )
    .limit(1)
    .for("share");
  return Boolean(bearer);
}

/** A departure's live links follow its new end; handoffs and receipts keep their own windows. */
export async function realignTripLinkExpiry(
  tx: DbExecutor,
  input: { shopId: string; endsAt: Date; now?: Date } & (
    | { tripId: string; bookingId?: never }
    | { bookingId: string; tripId?: never }
  ),
): Promise<void> {
  const expiresAt = capabilityExpiryFor(input.endsAt, input.now ?? nowDate());
  await tx
    .update(bookingCapabilities)
    .set({ expiresAt })
    .where(
      and(
        eq(bookingCapabilities.shopId, input.shopId),
        isNull(bookingCapabilities.revokedAt),
        isNull(bookingCapabilities.sourceCapabilityId),
        ne(bookingCapabilities.purpose, "handoff"),
        input.bookingId !== undefined
          ? eq(bookingCapabilities.bookingId, input.bookingId)
          : inArray(
              bookingCapabilities.bookingId,
              tx
                .select({ id: bookings.id })
                .from(bookings)
                .where(and(eq(bookings.tripId, input.tripId), eq(bookings.shopId, input.shopId))),
            ),
      ),
    );
}

/** Stamp `revoked_at` on every unrevoked row of a booking (optionally one purpose), expired ones included. */
export async function revokeBookingCapabilities(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; purpose?: CapabilityPurpose; now?: Date },
): Promise<void> {
  const now = input.now ?? nowDate();
  const conditions = [
    eq(bookingCapabilities.shopId, input.shopId),
    eq(bookingCapabilities.bookingId, input.bookingId),
    isNull(bookingCapabilities.revokedAt),
  ];
  if (input.purpose) conditions.push(eq(bookingCapabilities.purpose, input.purpose));
  await db
    .update(bookingCapabilities)
    .set({ revokedAt: now })
    .where(and(...conditions));
}

/**
 * Revoke every link sent to the person's old contact: delivered rows of any purpose, and `course_forms` rows
 * delivered or not (they are mailed after minting). The undelivered browser readiness link stays.
 */
export async function revokeBookingLinksSentToPerson(
  db: DbExecutor,
  input: { shopId: string; personId: string; now?: Date },
): Promise<void> {
  await db
    .update(bookingCapabilities)
    .set({ revokedAt: input.now ?? nowDate() })
    .where(
      and(
        eq(bookingCapabilities.shopId, input.shopId),
        or(
          eq(bookingCapabilities.delivered, true),
          eq(bookingCapabilities.purpose, "course_forms"),
        ),
        isNull(bookingCapabilities.revokedAt),
        inArray(
          bookingCapabilities.bookingId,
          db
            .select({ id: bookings.id })
            .from(bookings)
            .where(and(eq(bookings.shopId, input.shopId), eq(bookings.personId, input.personId))),
        ),
      ),
    );
}
