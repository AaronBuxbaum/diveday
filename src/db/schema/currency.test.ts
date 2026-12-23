import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SHOP_CURRENCIES } from "@/lib/money/money";
import { fileScopedShopContext } from "@/test/db";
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

  it("is that list's own type on every column a shop's money is counted in", async () => {
    const typed = await ctx.db.execute<{ at: string }>(
      sql`select table_name || '.' || column_name as at from information_schema.columns
        where table_schema = 'public' and udt_name = ${currencyCode.enumName}`,
    );
    const columns = typed.rows.map((row) => row.at);
    for (const [table, column] of CURRENCY_COLUMNS) {
      expect(columns).toContain(`${table}.${column}`);
    }
  });

  for (const [table, column] of SEEDED) {
    it(`refuses ${table}.${column} outside that list`, async () => {
      const rows = await ctx.db.execute<Record<string, unknown>>(
        sql`select 1 from ${sql.raw(table)}`,
      );
      expect(rows.rows.length).toBeGreaterThan(0);
      await expect(
        ctx.db.execute(sql`update ${sql.raw(table)} set ${sql.raw(column)} = 'xyz'`),
      ).rejects.toMatchObject({ cause: { code: "22P02" } });
    });
  }
});
