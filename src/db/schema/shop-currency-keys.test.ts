import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext({ history: true });

const NOT_THE_SHOPS_MONEY = {
  imported_payment_history: "the imported file's currency, as written",
  interests: "a charter quote: what a sent reply said, never charged or summed",
  payment_disputes: "Stripe's",
  pricing_volume_statements: "DiveDay's fee, a statement per currency collected",
  shop_stripe_accounts: "Stripe's account default",
  shop_subscriptions: "DiveDay's subscription",
  stripe_payouts: "Stripe's",
  stripe_refund_failures: "Stripe's",
};

const otherCurrency = () =>
  sql`(select case when currency = 'eur' then 'gbp' else 'eur' end::currency_code from shops where id = ${ctx.shop.id})`;

describe("a shop's money is in the shop's currency", () => {
  it("keys every table with a currency to the shop's own, or says whose money it is", async () => {
    const held = await ctx.db.execute<{ name: string }>(
      sql`select conrelid::regclass::text as name from pg_constraint where contype = 'f' and conname like '%_shop_currency_fk'`,
    );
    const withCurrency = await ctx.db.execute<{ name: string }>(
      sql`select distinct table_name as name from information_schema.columns
        join information_schema.tables using (table_schema, table_name)
        where table_schema = 'public' and table_type = 'BASE TABLE'
          and column_name like '%currency%' and table_name <> 'shops'`,
    );
    expect(withCurrency.rows.map((row) => row.name).sort()).toEqual(
      [...held.rows.map((row) => row.name), ...Object.keys(NOT_THE_SHOPS_MONEY)].sort(),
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
