import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { type OrderStatus, orders } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { anOrder } from "@/test/diver-money";
import { insertPerson } from "@/test/rows";
import { refundOrder } from "../orders";
import { connectedShop, fakeInvoicing } from "../orders.test-support";

const ctx = fileScopedShopContext();

async function refundOf(status: OrderStatus, amountPaidCents: number) {
  const { db, shop } = ctx;
  await connectedShop(db, shop.id);
  const person = await insertPerson(db, shop.id, { fullName: "Refund Rita" });
  const id = randomUUID();
  await db.insert(orders).values(
    anOrder({
      id,
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status,
      totalCents: 9_500,
      amountPaidCents,
      stripeInvoiceId: `in_${id}`,
      stripePaymentIntentId: `pi_${id}`,
    }),
  );
  const outcome = await refundOrder(db, shop.id, id, fakeInvoicing());
  const [after] = await db.select().from(orders).where(eq(orders.id, id));
  return { outcome: outcome.status, status: after?.status, heldCents: after?.amountPaidCents };
}

it.each([
  ["paid", 9_500],
  ["partly_refunded", 4_750],
] as const)("gives back what a %s order holds", async (status, cents) => {
  expect(await refundOf(status, cents)).toEqual({
    outcome: "refunded",
    status: "refunded",
    heldCents: 0,
  });
});

it.each([
  ["open", 9_500],
  ["void", 9_500],
  ["uncollectible", 9_500],
  ["refunded", 0],
  ["paid", 0],
] as const)("refuses a %s order at %s", async (status, cents) => {
  expect(await refundOf(status, cents)).toEqual({ outcome: "not_paid", status, heldCents: cents });
});
