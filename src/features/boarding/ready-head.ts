import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, shops, trips } from "@/db/schema/index";
import { liveTrip } from "@/db/trips/trips";
import type { ReadyPageData } from "@/features/boarding/ready";

/**
 * **What the afterglow needs, and nothing else**: the slice of
 * {@link ReadyPageData} the page reads before it knows whether this diver's
 * day is over, in the same shape so the same code takes either. Once the boat
 * is home the page reads this and the dock, and the full loader (the
 * readiness engine, payments, gear, the party) runs only if the page stays on
 * the thread.
 */
export type ReadyPageHead = {
  shop: Pick<ReadyPageData["shop"], "id" | "defaultLocale" | "contactEmail" | "contactPhone">;
  detail: {
    cancelled: boolean;
    trip: { id: string; endsAt: Date };
    shop: { name: string; timezone: string };
  };
  identityHeld: boolean;
  turnedAway: boolean;
};

export async function getReadyPageHead(
  db: AppDb,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<ReadyPageHead | null> {
  const [row] = await db
    .select({
      status: bookings.status,
      turnedAwayAt: bookings.turnedAwayAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      tripId: trips.id,
      endsAt: trips.endsAt,
      defaultLocale: shops.defaultLocale,
      contactEmail: shops.contactEmail,
      contactPhone: shops.contactPhone,
      shopName: shops.name,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), liveTrip()))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  return {
    shop: {
      id: shopId,
      defaultLocale: row.defaultLocale,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
    },
    detail: {
      cancelled: row.status === "cancelled",
      trip: { id: row.tripId, endsAt: row.endsAt },
      shop: { name: row.shopName, timezone: row.timezone },
    },
    identityHeld: row.identityUnconfirmedAt !== null,
    turnedAway: row.status === "no_show" && row.turnedAwayAt !== null,
  };
}
