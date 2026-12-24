import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { createPerson } from "@/db/people/people";
import { shops, tripCreditEntries } from "@/db/schema";
import { toEmail } from "@/lib/people/email";
import { seededShopContext } from "@/test/db";
import { insertShop } from "@/test/substrate-fixtures/db/gear-counter-rentals-test-fixtures";
import { setShopCurrency } from "./shop-currency";

async function currencyOf(db: AppDb, shopId: string) {
  const [row] = await db
    .select({ currency: shops.currency })
    .from(shops)
    .where(eq(shops.id, shopId));
  return row?.currency;
}

async function rehomeOneRow(db: AppDb, table: string, from: string, to: string) {
  await db.execute(sql`set session_replication_role = replica`);
  await db.execute(
    sql`update ${sql.identifier(table)} set shop_id = ${to} where ctid = (select ctid from ${sql.identifier(table)} where shop_id = ${from} limit 1)`,
  );
  await db.execute(sql`set session_replication_role = origin`);
}

describe("setShopCurrency fixes the currency once the shop holds money", () => {
  it("switches a shop that has taken no money yet", async () => {
    const { db } = await seededShopContext();
    const fresh = await insertShop(db, "no-money-yet");
    expect(await setShopCurrency(db, fresh.id, "jpy")).toBe("saved");
    expect(await currencyOf(db, fresh.id)).toBe("jpy");
  });

  it("refuses the seeded shop, whose seats are paid and orders settled, and leaves usd", async () => {
    const { db, shop } = await seededShopContext();
    expect(await setShopCurrency(db, shop.id, "jpy")).toBe("money-exists");
    expect(await currencyOf(db, shop.id)).toBe("usd");
  });

  it("saves the currency the shop already has even when it holds money", async () => {
    const { db, shop } = await seededShopContext();
    expect(await setShopCurrency(db, shop.id, "usd")).toBe("saved");
  });

  it("answers no-shop for a shop that does not exist", async () => {
    const { db } = await seededShopContext();
    expect(await setShopCurrency(db, "00000000-0000-4000-8000-000000000000", "eur")).toBe(
      "no-shop",
    );
  });

  it.each([
    ["a payment or waiver on a seat", "booking_payment_events"],
    ["an order", "orders"],
    ["a checkout", "booking_checkouts"],
    ["a collection ledger entry", "collection_entries"],
  ])("refuses once the shop holds %s", async (_kind, table) => {
    const { db, shop } = await seededShopContext({ history: true });
    const fresh = await insertShop(db, `holds-${table.replaceAll("_", "-")}`);
    await rehomeOneRow(db, table, shop.id, fresh.id);
    expect(await setShopCurrency(db, fresh.id, "eur")).toBe("money-exists");
    expect(await currencyOf(db, fresh.id)).toBe("usd");
  });

  it("refuses once the shop granted a trip credit", async () => {
    const { db } = await seededShopContext();
    const fresh = await insertShop(db, "holds-trip-credit");
    const diver = await createPerson(db, {
      shopId: fresh.id,
      fullName: "Credit Holder",
      email: toEmail("credit-holder@example.com"),
      phone: null,
      origin: "counter",
    });
    await db.insert(tripCreditEntries).values({
      id: randomUUID(),
      shopId: fresh.id,
      personId: diver.id,
      actorPersonId: diver.id,
      currency: "usd",
      kind: "grant",
      reason: "goodwill",
      amountCents: 2000,
    });
    expect(await setShopCurrency(db, fresh.id, "eur")).toBe("money-exists");
  });
});
