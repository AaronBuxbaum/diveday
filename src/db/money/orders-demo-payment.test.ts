import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { orders, peopleWithRemoved, shops } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { recordDemoPaymentOnOpenOrder } from "./orders";

/**
 * **Record payment on a demo order**. A demo
 * invoice is made up, so the Stripe path stays shut; cash or the card machine
 * never touches Stripe, so the demo records it locally. The guard is the
 * shop row, read in the same transaction as the write, never the caller's
 * word: a real shop's order, another shop's order, a Stripe-backed method or
 * a non-staff caller is refused and nothing changes.
 */

// A key is set, so a reach for Stripe from this path would go out, and fails the test.
const stripe = vi.fn<typeof fetch>(async () => {
  throw new Error("the demo path reached for Stripe");
});

beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_demo");
  vi.stubGlobal("fetch", stripe);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(stripe).not.toHaveBeenCalled();
});

// A fresh database per test, not the file-scoped rollback: this file is money
// and its subject takes row locks (src/test/db.ts, "When NOT to use this").
async function fixture({ demo }: { demo: boolean }) {
  const { db, shop } = await seededShopContext();
  await db.update(shops).set({ isDemo: demo }).where(eq(shops.id, shop.id));
  const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const [guest] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Counter Guest", email: "counter-guest@example.com" })
    .returning();
  const open = async (values: Partial<typeof orders.$inferInsert> = {}) => {
    const [row] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: guest.id,
        createdByPersonId: staff,
        currency: "usd",
        totalCents: 34_000,
        stripeAccountId: "acct_demo",
        stripeCustomerId: "cus_demo",
        stripeInvoiceId: `in_demo_${crypto.randomUUID()}`,
        ...values,
      })
      .returning();
    return row;
  };
  return { db, shop, staff, guest, open };
}

async function reread(db: AppDb, id: string) {
  const [row] = await db.select().from(orders).where(eq(orders.id, id));
  return row;
}

describe("recordDemoPaymentOnOpenOrder", () => {
  it.each(["cash", "card_machine"] as const)(
    "settles an open demo invoice by %s, without Stripe",
    async (collection) => {
      const { db, shop, staff, open } = await fixture({ demo: true });
      const order = await open();
      const outcome = await recordDemoPaymentOnOpenOrder(db, {
        shopId: shop.id,
        orderId: order.id,
        actorPersonId: staff,
        collection,
      });
      expect(outcome.ok).toBe(true);
      expect(await reread(db, order.id)).toMatchObject({
        status: "paid",
        collection,
        amountPaidCents: 34_000,
        counterClaimedAt: null,
      });
    },
  );

  it("refuses a real shop's order and leaves it open", async () => {
    const { db, shop, staff, open } = await fixture({ demo: false });
    const order = await open();
    const outcome = await recordDemoPaymentOnOpenOrder(db, {
      shopId: shop.id,
      orderId: order.id,
      actorPersonId: staff,
      collection: "cash",
    });
    expect(outcome).toEqual({ ok: false, reason: "not_demo" });
    expect(await reread(db, order.id)).toMatchObject({
      status: "open",
      collection: "stripe_invoice",
      amountPaidCents: 0,
    });
  });

  it("refuses a real shop's order named through a demo shop's id", async () => {
    // The demo session's shop is demo; the order belongs to a real shop.
    const { db, shop, staff } = await fixture({ demo: true });
    const { shop: real, person: theirGuest } = await otherShop(db);
    const [theirs] = await db
      .insert(orders)
      .values({
        shopId: real.id,
        personId: theirGuest.id,
        createdByPersonId: theirGuest.id,
        currency: "usd",
        totalCents: 9_000,
        stripeAccountId: "acct_real",
        stripeCustomerId: "cus_real",
        stripeInvoiceId: "in_real_1",
      })
      .returning();
    const outcome = await recordDemoPaymentOnOpenOrder(db, {
      shopId: shop.id,
      orderId: theirs.id,
      actorPersonId: staff,
      collection: "cash",
    });
    expect(outcome.ok).toBe(false);
    expect(await reread(db, theirs.id)).toMatchObject({ status: "open", amountPaidCents: 0 });
    // And named through the real shop's own id, it is still not a demo.
    const direct = await recordDemoPaymentOnOpenOrder(db, {
      shopId: real.id,
      orderId: theirs.id,
      actorPersonId: staff,
      collection: "cash",
    });
    expect(direct.ok).toBe(false);
    expect(await reread(db, theirs.id)).toMatchObject({ status: "open", amountPaidCents: 0 });
  });

  it.each(["room_charge", "stripe_invoice", "gift", ""])(
    "refuses %j, which is not counter money",
    async (collection) => {
      const { db, shop, staff, open } = await fixture({ demo: true });
      const order = await open();
      const outcome = await recordDemoPaymentOnOpenOrder(db, {
        shopId: shop.id,
        orderId: order.id,
        actorPersonId: staff,
        // @ts-expect-error a method the counter does not take
        collection,
      });
      expect(outcome).toEqual({ ok: false, reason: "invalid" });
      expect((await reread(db, order.id))?.status).toBe("open");
    },
  );

  it("refuses a caller who is not staff here", async () => {
    const { db, shop, guest, open } = await fixture({ demo: true });
    const order = await open();
    const outcome = await recordDemoPaymentOnOpenOrder(db, {
      shopId: shop.id,
      orderId: order.id,
      actorPersonId: guest.id,
      collection: "cash",
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid" });
    expect((await reread(db, order.id))?.status).toBe("open");
  });

  it("refuses an order that is not an open invoice, and never pays one twice", async () => {
    const { db, shop, staff, open } = await fixture({ demo: true });
    const record = (orderId: string) =>
      recordDemoPaymentOnOpenOrder(db, {
        shopId: shop.id,
        orderId,
        actorPersonId: staff,
        collection: "cash",
      });
    const order = await open();
    expect((await record(order.id)).ok).toBe(true);
    expect(await record(order.id)).toEqual({ ok: false, reason: "invalid" });
    expect((await reread(db, order.id))?.amountPaidCents).toBe(34_000);

    const voided = await open({ status: "void", voidedAt: nowDate() });
    expect((await record(voided.id)).ok).toBe(false);
    const paidOnline = await open({ stripePaymentIntentId: "pi_demo_1" });
    expect((await record(paidOnline.id)).ok).toBe(false);
    expect(await record("00000000-0000-4000-8000-000000000999")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});
