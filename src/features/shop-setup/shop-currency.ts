import { eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asBoolean } from "@/db/platform/sql-values";
import { shops } from "@/db/schema";
import type { ShopCurrency } from "@/lib/money/money";

export type ShopCurrencyChange = "saved" | "money-exists" | "no-shop";

const shopHoldsMoney = (shopId: string) =>
  sql`
  exists (select 1 from booking_payment_events where shop_id = ${shopId})
  or exists (select 1 from orders where shop_id = ${shopId})
  or exists (select 1 from booking_checkouts where shop_id = ${shopId})
  or exists (select 1 from trip_credit_entries where shop_id = ${shopId})
  or exists (select 1 from collection_entries where shop_id = ${shopId})`.mapWith(asBoolean);

/**
 * Sets the currency the shop displays and charges in. Every stored `*_cents`
 * amount is an integer count of the currency's minor unit and nothing is
 * converted, so the currency is fixed once the shop holds money in it: a
 * payment, an order, a checkout, a trip credit or a collection entry. Before
 * that, a switch only reinterprets the price list, which the settings copy
 * says out loud.
 */
export async function setShopCurrency(
  db: DbExecutor,
  shopId: string,
  currency: ShopCurrency,
): Promise<ShopCurrencyChange> {
  return db.transaction(async (tx) => {
    const [shop] = await tx
      .select({ currency: shops.currency, holdsMoney: shopHoldsMoney(shopId) })
      .from(shops)
      .where(eq(shops.id, shopId))
      .for("no key update");
    if (!shop) return "no-shop";
    if (shop.currency === currency) return "saved";
    if (shop.holdsMoney) return "money-exists";
    await tx.update(shops).set({ currency }).where(eq(shops.id, shopId));
    return "saved";
  });
}
