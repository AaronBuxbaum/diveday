import { eq, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { allOf } from "@/db/platform/conditions";
import { includingDeleted, tripsWithDeleted } from "@/db/schema";

export type ShopTrip = { shopId: string; tripId: string };

export function tripOwnedBy(tripId: AnyPgColumn, shopId: string): SQL {
  return sql`exists (select 1 from ${includingDeleted(tripsWithDeleted)} where ${tripsWithDeleted.id} = ${tripId} and ${tripsWithDeleted.shopId} = ${shopId})`;
}

export function onShopTrip(tripId: AnyPgColumn, trip: ShopTrip): SQL {
  return allOf(eq(tripId, trip.tripId), tripOwnedBy(tripId, trip.shopId));
}
