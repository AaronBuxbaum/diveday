import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, personRoles } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { getOrderDetailPage } from "./order-detail-page";

const ctx = fileScopedShopContext({ history: true });

async function fixtures() {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const [bookedInvoice] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.shopId, shop.id), isNotNull(orders.bookingId), ne(orders.status, "paid")))
    .orderBy(orders.id)
    .limit(1);
  const [paidCounterSale] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.shopId, shop.id),
        isNull(orders.bookingId),
        eq(orders.status, "paid"),
        ne(orders.collection, "stripe_invoice"),
        isNull(orders.stripeInvoiceId),
      ),
    )
    .orderBy(orders.id)
    .limit(1);
  if (!bookedInvoice || !paidCounterSale)
    throw new Error("expected a seeded unpaid booking order and a paid counter sale");
  return { db, shop, owner, captain, bookedInvoice, paidCounterSale };
}

describe("getOrderDetailPage — what the order page offers", () => {
  it("offers the dispute sheet for an order raised for a seat, and no counter void on an unpaid one", async () => {
    const { db, shop, owner, bookedInvoice } = await fixtures();
    const page = await getOrderDetailPage(db, {
      shopId: shop.id,
      orderId: bookedInvoice.id,
      personId: owner,
    });
    expect(page?.can).toMatchObject({ disputeSheet: true, voidCounter: false });
  });

  it("offers a counter void for a paid counter sale, and no dispute sheet without a seat", async () => {
    const { db, shop, owner, paidCounterSale } = await fixtures();
    const page = await getOrderDetailPage(db, {
      shopId: shop.id,
      orderId: paidCounterSale.id,
      personId: owner,
    });
    expect(page?.can).toMatchObject({ disputeSheet: false, voidCounter: true });
  });

  it("offers an open invoice's void to the front desk and an owner, never to a captain", async () => {
    const { db, shop, owner, captain, bookedInvoice } = await fixtures();
    const mayVoid = async (personId: string) =>
      (await getOrderDetailPage(db, { shopId: shop.id, orderId: bookedInvoice.id, personId }))?.can
        .voidInvoice;
    expect(await mayVoid(owner)).toBe(true);
    expect(await mayVoid(captain)).toBe(false);
    await db.update(personRoles).set({ role: "desk" }).where(eq(personRoles.personId, captain));
    expect(await mayVoid(captain)).toBe(true);
  });

  it("offers neither to a captain, whatever the order", async () => {
    const { db, shop, captain, bookedInvoice, paidCounterSale } = await fixtures();
    for (const order of [bookedInvoice, paidCounterSale]) {
      const page = await getOrderDetailPage(db, {
        shopId: shop.id,
        orderId: order.id,
        personId: captain,
      });
      expect(page?.can).toMatchObject({ disputeSheet: false, voidCounter: false });
    }
  });
});
