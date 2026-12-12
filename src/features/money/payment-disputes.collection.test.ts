import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { collectionEntries, orders, peopleWithRemoved } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { type DisputeEvent, recordStripeDispute } from "./payment-disputes";

const ctx = fileScopedShopContext();
const NO_SOURCE = { findSource: async () => ({ status: "none" as const }) };

function lostDispute(at: string): DisputeEvent {
  return {
    stripeAccountId: "acct_demo",
    eventType: "charge.dispute.closed",
    occurredAt: new Date(at),
    dispute: {
      id: "dp_lost",
      paymentIntentId: "pi_lost",
      amountCents: 12_000,
      currency: "usd",
      reason: "fraudulent",
      status: "lost",
      evidenceDueBy: null,
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
    },
  };
}

it("takes a lost dispute's amount back out of the order's collected volume", async () => {
  const { db, shop } = ctx;
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Lost Dispute Payer" })
    .returning({ id: peopleWithRemoved.id });
  if (!person) throw new Error("person missing");
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status: "paid",
      paidAt: nowDate(),
      currency: "usd",
      totalCents: 12_000,
      amountPaidCents: 12_000,
      stripeAccountId: "acct_demo",
      stripeCustomerId: "cus_lost",
      stripeInvoiceId: "in_pi_lost",
      stripePaymentIntentId: "pi_lost",
    })
    .returning();
  if (!order) throw new Error("order insert failed");
  await db.transaction((tx) => recordOrderCollection(tx, shop.id, order.id));
  const lots = async () =>
    (await db.select().from(collectionEntries).where(eq(collectionEntries.sourceId, order.id)))
      .map((lot) => lot.amountCents)
      .sort((a, b) => a - b);
  expect(await lots()).toEqual([12_000]);
  expect(
    await recordStripeDispute(db, lostDispute("2026-10-05T00:00:00.000Z"), NO_SOURCE),
  ).toMatchObject({
    status: "recorded",
  });
  expect(await lots()).toEqual([-12_000, 12_000]);
});
