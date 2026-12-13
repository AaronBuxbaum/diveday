import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext({ history: true });

const MONEY_TABLES = [
  "orders",
  "booking_checkouts",
  "booking_payment_events",
  "trip_credit_entries",
  "collection_entries",
] as const;

const otherCurrency = () =>
  sql`(select case when currency = 'eur' then 'gbp' else 'eur' end::currency_code from shops where id = ${ctx.shop.id})`;

describe("a shop's money is in the shop's currency", () => {
  it("keys every money row to the shop's own currency", async () => {
    const held = await ctx.db.execute<{ name: string }>(
      sql`select conname as name from pg_constraint where contype = 'f' and conname like '%_shop_currency_fk'`,
    );
    expect(held.rows.map((row) => row.name).sort()).toEqual(
      MONEY_TABLES.map((table) => `${table}_shop_currency_fk`).sort(),
    );
  });

  it("refuses a switch once the shop holds money, whatever wrote it", async () => {
    await refusedBy(
      ctx.db,
      "_shop_currency_fk",
      sql`update shops set currency = ${otherCurrency()} where id = ${ctx.shop.id}`,
    );
  });

  it("refuses an order written in another currency than the shop's", async () => {
    await refusedBy(
      ctx.db,
      "orders_shop_currency_fk",
      sql`update orders set currency = ${otherCurrency()}
        where id = (select id from orders where shop_id = ${ctx.shop.id} limit 1)`,
    );
  });
});
