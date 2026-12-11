import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { activityEventsAllAudiences } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { purchaseRefundHistory, recordPurchase, recordPurchaseRefund } from "./store";

const ctx = fileScopedShopContext();
const SHOWN = 50;

async function soldPurchase() {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const [entry] = trip ? await getTripRoster(db, shop.id, trip.id) : [];
  if (!entry) throw new Error("missing person");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const sale = await recordPurchase(db, {
    attemptId: randomUUID(),
    shopId: shop.id,
    personId: entry.person.id,
    createdByPersonId: captain,
    collection: "bank_transfer",
    currency: "usd",
    taxCents: 0,
    tipCents: 0,
    receiptReference: "History-1",
    lineItems: [
      { kind: "merchandise", description: "Reef shirt", quantity: 1, unitAmountCents: 5000 },
    ],
  });
  if (!sale.ok) throw new Error("receipt failed");
  return { db, shop, owner, order: sale.order };
}

it("lists a refund with who gave it and the reason", async () => {
  const { db, shop, owner, order } = await soldPurchase();
  expect(await purchaseRefundHistory(db, shop.id, order.id)).toEqual([]);
  await recordPurchaseRefund(db, {
    shopId: shop.id,
    orderId: order.id,
    actorPersonId: owner,
    attemptId: randomUUID(),
    amountCents: 500,
    currency: "usd",
    expectedRefundedCents: 0,
    reason: "Wrong size",
  });
  const history = await purchaseRefundHistory(db, shop.id, order.id);
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    params: { amountCents: "500", reason: "Wrong size" },
    actorName: expect.any(String),
  });
});

it("shows the newest fifty refund lines of an order", async () => {
  const { db, shop, owner, order } = await soldPurchase();
  const line = (orderId: string, amountCents: number) => ({
    shopId: shop.id,
    orderId,
    actorPersonId: owner,
    code: "order_refunded" as const,
    audience: "staff" as const,
    params: {
      actor: "Owner",
      amountCents: String(amountCents),
      currency: "usd",
      reason: "Returned",
      purchaseRefund: "true",
    },
  });
  for (let n = 1; n <= SHOWN + 1; n++)
    await db.insert(activityEventsAllAudiences).values(line(order.id, n));
  const history = await purchaseRefundHistory(db, shop.id, order.id);
  expect(history).toHaveLength(SHOWN);
  expect(history[0]?.params).toMatchObject({ amountCents: String(SHOWN + 1) });
});
