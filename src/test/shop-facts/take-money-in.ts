import { z } from "zod";
import type { AppDb } from "@/db/client";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import { SHOP_CURRENCIES } from "@/lib/money/money";

export const takeMoneyInArgs = z.object({ currency: z.enum(SHOP_CURRENCIES) }).strict();

export async function takeMoneyIn(
  db: AppDb,
  shopId: string,
  { currency }: z.output<typeof takeMoneyInArgs>,
) {
  await reseedShopMoneyInCurrency(db, shopId, currency);
}
