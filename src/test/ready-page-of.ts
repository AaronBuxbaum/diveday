import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings } from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";

/** The diver's page for a seat, read as its own link reads it: by the shop and the booking together. */
export async function readyPageOf(db: AppDb, bookingId: string, now?: Date) {
  const [seat] = await db
    .select({ shopId: bookings.shopId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return seat ? getReadyPageData(db, { shopId: seat.shopId, bookingId }, now) : null;
}
