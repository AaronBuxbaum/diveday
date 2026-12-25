import { and, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings } from "@/db/schema";
import { signRecapToken, verifyRecapToken } from "@/lib/after-the-dive/recap-links";

/**
 * **The recap link's one door**. The token is a signed booking
 * id and epoch (`src/lib/after-the-dive/recap-links.ts`); it opens only while the booking
 * still holds that epoch, so a link mailed to an address since corrected opens
 * nothing. Every recap surface (the page, its actions, the photo upload, the
 * dive log, the link preview) reads the booking through this, never through
 * `verifyRecapToken` alone.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function openRecapLink(db: DbExecutor, token: string): Promise<string | null> {
  return (await openRecapSeat(db, token))?.bookingId ?? null;
}

// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function openRecapSeat(
  db: DbExecutor,
  token: string,
): Promise<{ shopId: string; bookingId: string } | null> {
  const claim = verifyRecapToken(token);
  if (!claim) return null;
  const [booking] = await db
    .select({ shopId: bookings.shopId, bookingId: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.id, claim.bookingId), eq(bookings.recapLinkEpoch, claim.epoch)))
    .limit(1);
  return booking ?? null;
}

/** A recap token for the booking at its current epoch, or null for no such booking. */
export async function recapTokenFor(
  db: DbExecutor,
  seat: { shopId: string; bookingId: string },
): Promise<string | null> {
  const [booking] = await db
    .select({ epoch: bookings.recapLinkEpoch })
    .from(bookings)
    .where(and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, seat.shopId)))
    .limit(1);
  return booking ? signRecapToken(seat.bookingId, booking.epoch) : null;
}

/**
 * Retire every recap link to one person's bookings in a shop: the epoch moves
 * on, and a link signed under the old one opens nothing. Called with every
 * change to the person's email or phone (`revokeLinksSentToOldContact`).
 */
export async function retireRecapLinks(
  db: DbExecutor,
  input: { shopId: string; personId: string },
): Promise<void> {
  await db
    .update(bookings)
    .set({ recapLinkEpoch: sql`${bookings.recapLinkEpoch} + 1` })
    .where(and(eq(bookings.shopId, input.shopId), eq(bookings.personId, input.personId)));
}
