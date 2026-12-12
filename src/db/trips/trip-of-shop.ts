import { and, eq, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { includingDeleted, tripsWithDeleted } from "@/db/schema";

export type ShopTrip = { shopId: string; tripId: string };

export function onShopTrip(tripId: AnyPgColumn, trip: ShopTrip): SQL {
  const owned = sql`exists (select 1 from ${includingDeleted(tripsWithDeleted)} where ${tripsWithDeleted.id} = ${tripId} and ${tripsWithDeleted.shopId} = ${trip.shopId})`;
  return and(eq(tripId, trip.tripId), owned) as SQL;
}
