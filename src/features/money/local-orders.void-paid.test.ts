import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createPerson } from "@/db/people/people";
import { orders } from "@/db/schema";
import { toEmail } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { createLocalOrder, recordLocalOrderReceipt, voidLocalOrder } from "./local-orders";

const context = fileScopedShopContext();

it("refuses to void a local invoice whose cash was already recorded", async () => {
  const { db, shop } = context;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const payer = await createPerson(db, {
    shopId: shop.id,
    fullName: "Cash paying diver",
    email: toEmail("cash-paying@example.com"),
    phone: null,
    origin: "counter",
  });
  const created = await createLocalOrder(db, {
    shopId: shop.id,
    personId: payer.id,
    actorPersonId: owner,
    attemptId: randomUUID(),
    currency: "usd",
    description: "Rental",
    lineItems: [
      { kind: "rental" as const, description: "BCD rental", quantity: 1, unitAmountCents: 10000 },
    ],
  });
  if (!created.ok) throw new Error("expected the order to open");
  const paid = await recordLocalOrderReceipt(db, {
    shopId: shop.id,
    orderId: created.order.id,
    actorPersonId: owner,
    attemptId: randomUUID(),
    currency: "usd",
    expectedTotalCents: created.order.totalCents,
    collection: "cash",
    tipCents: 0,
    receiptReference: null,
  });
  expect(paid).toMatchObject({ ok: true });

  const voided = await voidLocalOrder(db, {
    shopId: shop.id,
    orderId: created.order.id,
    actorPersonId: owner,
  });
  expect(voided).toMatchObject({ ok: false });
  const [row] = await db
    .select({ status: orders.status })
    .from(orders)
    .where(eq(orders.id, created.order.id));
  expect(row?.status).toBe("paid");
});
