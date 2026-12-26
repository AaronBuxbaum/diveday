import { and, asc, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { bookingPaymentEvents, collectionEntries, orders } from "@/db/schema";
import { seededShopContext } from "@/test/db";

describe("seeded money reads as the product's own writers record it", () => {
  it("settles every invoiced seat as an order", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const entries = await db
      .select({ operation: bookingPaymentEvents.operation })
      .from(bookingPaymentEvents)
      .where(
        and(eq(bookingPaymentEvents.shopId, shop.id), isNotNull(bookingPaymentEvents.orderId)),
      );
    expect(entries.length).toBeGreaterThan(0);
    expect(new Set(entries.map((entry) => entry.operation))).toEqual(new Set(["order_settled"]));
  });

  it("leaves the order ledger as it was when the product records it again", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const ledger = () =>
      db.select().from(collectionEntries).where(eq(collectionEntries.shopId, shop.id));
    const before = await ledger();
    expect(before.length).toBeGreaterThan(0);
    const seeded = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.shopId, shop.id));
    for (const order of seeded) await recordOrderCollection(db, shop.id, order.id);
    expect(await ledger()).toEqual(before);
  });

  it("names the state each payment entry changed", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const entries = await db
      .select()
      .from(bookingPaymentEvents)
      .where(eq(bookingPaymentEvents.shopId, shop.id))
      .orderBy(asc(bookingPaymentEvents.seq));
    const reached = new Map<string, string>();
    for (const { bookingId, status, previousStatus } of entries) {
      expect(previousStatus).toBe(reached.get(bookingId) ?? null);
      if (status === "refunded") expect(previousStatus).not.toBeNull();
      reached.set(bookingId, status);
    }
    expect([...reached.values()]).toContain("refunded");
  });
});
