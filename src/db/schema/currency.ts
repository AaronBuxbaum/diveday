import { getColumnTable, getTableName, sql } from "drizzle-orm";
import { check, foreignKey, type PgColumn, pgEnum } from "drizzle-orm/pg-core";
import { SHOP_CURRENCIES } from "@/lib/money/money";

export const currencyCode = pgEnum("currency_code", SHOP_CURRENCIES);

export function knownCurrency(column: PgColumn) {
  return check(
    `${getTableName(getColumnTable(column))}_${column.name}_known`,
    sql`${column} = any(enum_range(null::${sql.raw(currencyCode.enumName)})::text[])`,
  );
}

export function inShopCurrency(
  shopId: PgColumn,
  currency: PgColumn,
  shop: { id: PgColumn; currency: PgColumn },
) {
  return [
    knownCurrency(currency),
    foreignKey({
      name: `${getTableName(getColumnTable(currency))}_shop_currency_fk`,
      columns: [shopId, currency],
      foreignColumns: [shop.id, shop.currency],
    }),
  ];
}
