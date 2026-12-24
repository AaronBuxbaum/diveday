/** One booking's status, for the seat a no-show releases and a boarding takes back. */

/** Every code on this booking's trail. */
import { and, asc, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { activityEvents, bookings } from "@/db/schema";

export async function statusOf(db: AppDb, bookingId: string) {
  const [row] = await db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return row?.status;
}

export async function activityCodesFor(db: AppDb, bookingId: string) {
  const rows = await db
    .select({
      code: activityEvents.code,
      occurredAt: activityEvents.occurredAt,
    })
    .from(activityEvents)
    .innerJoin(
      bookings,
      and(eq(bookings.id, activityEvents.bookingId), eq(activityEvents.shopId, bookings.shopId)),
    )
    .where(eq(activityEvents.bookingId, bookingId))
    .orderBy(...unshownOrder(asc(activityEvents.occurredAt), asc(activityEvents.id)));
  return rows.map((row) => row.code);
}
