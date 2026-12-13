import { eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { shops } from "@/db/schema";
import {
  SHOP_FEATURE_COLUMNS,
  type ShopFeature,
  type ShopFeatureColumn,
} from "@/lib/shop-setup/shop-features";

/**
 * Whether the shop has one optional feature on. A server action behind a
 * switch asks this before it writes, so a hand-built post to a feature the
 * shop turned off writes nothing (the page that held the form is gone).
 */
export async function shopHasFeatureOn(
  db: DbExecutor,
  shopId: string,
  feature: ShopFeature,
): Promise<boolean> {
  const [shop] = await db
    .select({ on: shops[SHOP_FEATURE_COLUMNS[feature]] })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.on === true;
}

/**
 * The on/off columns the Features page writes: the optional features, Stripe
 * Tax, the crew schedule and the three kinds of diving.
 */
export type ShopSwitches = Partial<
  Pick<
    typeof shops.$inferSelect,
    | ShopFeatureColumn
    | "taxEnabled"
    | "crewScheduleEnabled"
    | "hasBoatDiving"
    | "hasShoreDiving"
    | "hasPoolDiving"
  >
>;

/** Everything one Save of the Features page writes: its switches, and the notes for AI when drawn. */
export type FeaturesPageWrite = ShopSwitches &
  Partial<Pick<typeof shops.$inferSelect, "replyNotes">>;

/**
 * Writes the Features page's switches (and, when the page drew the box, the
 * notes for AI) in one statement, so a save lands whole or not at all. A
 * column absent from `switches` is left as it was: only the rows the page
 * drew, and the reader may flip, are ever named.
 */
export async function setShopSwitches(db: AppDb, shopId: string, switches: FeaturesPageWrite) {
  if (Object.keys(switches).length === 0) return null;
  const [shop] = await db.update(shops).set(switches).where(eq(shops.id, shopId)).returning();
  return shop ?? null;
}
