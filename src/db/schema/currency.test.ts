import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SHOP_CURRENCIES } from "@/lib/money/money";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";
import { currencyCode } from "./currency";

const ctx = fileScopedShopContext({ history: true });

const SEEDED = [
  ["shops", "currency"],
  ["orders", "currency"],
  ["booking_checkouts", "currency"],
  ["booking_payment_events", "currency"],
  ["collection_entries", "currency"],
] as const;

const CURRENCY_COLUMNS = [
  ...SEEDED,
  ["trip_credit_entries", "currency"],
  ["pricing_volume_statements", "currency"],
  ["interests", "charter_quote_currency"],
] as const;

describe("a stored currency", () => {
  it("is a code from the one list the app offers", () => {
    expect(currencyCode.enumValues).toEqual([...SHOP_CURRENCIES]);
  });

  it("is held to that list on every column a shop's money is counted in", async () => {
    const held = await ctx.db.execute<{ name: string }>(
      sql`select conname as name from pg_constraint where contype = 'c' and conname like '%_known'`,
    );
    const names = held.rows.map((row) => row.name);
    for (const [table, column] of CURRENCY_COLUMNS) {
      expect(names).toContain(`${table}_${column}_known`);
    }
  });

  for (const [table, column] of SEEDED) {
    it(`refuses ${table}.${column} outside that list`, async () => {
      const rows = await ctx.db.execute(sql`select 1 from ${sql.raw(table)}`);
      expect(rows.rows.length).toBeGreaterThan(0);
      await refusedBy(
        ctx.db,
        `${table}_${column}_known`,
        sql`update ${sql.raw(table)} set ${sql.raw(column)} = 'xyz'`,
      );
    });
  }
});
