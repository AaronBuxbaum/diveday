import { and, count, eq, isNull, sql } from "drizzle-orm";
import { cache } from "react";
import type { AppDb } from "@/db/client";
import { gearItems, orders, shops, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips-live";

/**
 * **The shop's rarely-changing facts, read once per staff render** (issue #4395).
 *
 * A staff render used to pay one statement each for whether the shop has a departure, has ever
 * taken an order, or keeps a fleet, from the chrome and from Today alike, on a pool of ten connections. These are
 * existence and count facts, so they come back in one statement, and `cache()` shares it between
 * the layout's chrome and the page for the length of a render.
 *
 * Nothing in here is an authorization gate. `canPersonViewShopReports` and the other live gates
 * stay their own reads on purpose (issue #1930), and the Stripe account stays a separate cached
 * read because callers need the row, not a flag.
 */
export type ShopRenderFacts = {
  /** Live departures, past and future: the first-run checklist's gate. */
  tripCount: number;
  /** Any order at all, ever: the setup ledger's payments row. */
  everTakenAnOrder: boolean;
  /** Live rental units: whether Gear stays in the nav of a shop that switched its bench off. */
  gearItemCount: number;
};

async function readShopRenderFacts(db: AppDb, shopId: string): Promise<ShopRenderFacts> {
  const tripCount = db
    .select({ n: count() })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), liveTrip()));
  const anyOrder = db.select({ one: sql`1` }).from(orders).where(eq(orders.shopId, shopId));
  const gearCount = db
    .select({ n: count() })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shopId), isNull(gearItems.deletedAt)));
  const [row] = await db
    .select({
      tripCount: sql<number>`(${tripCount})`.mapWith(Number),
      everTakenAnOrder: sql<boolean>`exists (${anyOrder})`,
      gearItemCount: sql<number>`(${gearCount})`.mapWith(Number),
    })
    .from(shops)
    .where(eq(shops.id, shopId));
  if (!row) throw new Error(`shop render facts: no shop ${shopId}`);
  return row;
}

/**
 * Memoized for one React render, per shop. `db` is compared by identity and is one object per
 * request. Whether a person closed the orientation is theirs, not the shop's, and stays its own
 * read (`isOrientationDismissed`).
 */
export const shopRenderFacts = cache(
  (db: AppDb, shopId: string): Promise<ShopRenderFacts> => readShopRenderFacts(db, shopId),
);
