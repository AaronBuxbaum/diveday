import { getColumnTable, getTableName } from "drizzle-orm";
import { foreignKey, type PgColumn, pgEnum } from "drizzle-orm/pg-core";
import { SHOP_CURRENCIES } from "@/lib/money/money";

export const currencyCode = pgEnum("currency_code", SHOP_CURRENCIES);

export function inShopCurrency(
  shopId: PgColumn,
  currency: PgColumn,
  shop: { id: PgColumn; currency: PgColumn },
) {
  return [
    foreignKey({
      name: `${getTableName(getColumnTable(currency))}_shop_currency_fk`,
      columns: [shopId, currency],
      foreignColumns: [shop.id, shop.currency],
    }),
  ];
}
