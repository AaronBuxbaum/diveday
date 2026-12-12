/** One booking's status, for the seat a no-show releases and a boarding takes back. */

/** Every code on this booking's trail. */
import { asc, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { activityEventsAllAudiences, bookings } from "@/db/schema";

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
      code: activityEventsAllAudiences.code,
      occurredAt: activityEventsAllAudiences.occurredAt,
    })
    // biome-ignore lint/plugin/eventScope: inspect this isolated test booking's complete audit trail, including evidence that a writer did not append an event.
    .from(activityEventsAllAudiences)
    .where(eq(activityEventsAllAudiences.bookingId, bookingId))
    // biome-ignore lint/plugin/timeIdOrder: test-only audit inspection; no staff or diver list is rendered from this order.
    .orderBy(asc(activityEventsAllAudiences.occurredAt), asc(activityEventsAllAudiences.id));
  return rows.map((row) => row.code);
}
