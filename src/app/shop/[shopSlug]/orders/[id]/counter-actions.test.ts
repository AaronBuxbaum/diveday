import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { aCounterPaidOrder } from "@/test/diver-money";
import "@/test/fake-analytics";
import { integrationEvents, orders, peopleWithRemoved, personRoles, shops } from "@/db/schema";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

/** **Record payment, demo and real**. */

vi.mock("@/features/accounts/step-up", () => ({
  hasRequiredStepUp: vi.fn(async () => true),
}));
vi.mock("@/features/accounts/security-step-up", () => ({
  stepUpChallengeUrl: vi.fn(() => "/step-up"),
}));
vi.mock("@/features/shop-setup/integrations", () => ({
  dispatchIntegrationsAfterResponse: vi.fn(),
}));
vi.mock("@/db/day/shop-activity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/day/shop-activity")>();
  return { ...actual, recordShopActivity: vi.fn() };
});
vi.mock("@/db/money/orders", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/orders")>();
  return {
    ...actual,
    recordPaymentOnOpenOrder: vi.fn(),
    recordDemoPaymentOnOpenOrder: vi.fn(),
  };
});

import { releaseHeldSendAction, undoHeldSendAction } from "@/app/actions/held-sends";
import { recordDemoPaymentOnOpenOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { afterTheSessionGate, signInAsPerson } from "@/test/harness";
import {
  holdCounterPaymentAction,
  recordRoomChargeAction,
  settledCounterPaymentHrefAction,
  voidCounterAction,
} from "./counter-actions";

async function as({ demo }: { demo: boolean }) {
  const { db, shop } = ctx;
  vi.mocked(recordPaymentOnOpenOrder).mockReset();
  vi.mocked(recordDemoPaymentOnOpenOrder).mockReset();
  await db.update(shops).set({ isDemo: demo }).where(eq(shops.id, shop.id));
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId);
  const [guest] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Counter Guest", email: "counter-hold@example.com" })
    .returning();
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: guest.id,
      createdByPersonId: personId,
      currency: "usd",
      totalCents: 34_000,
      stripeAccountId: "acct_test",
      stripeCustomerId: "cus_test",
      stripeInvoiceId: `in_test_${crypto.randomUUID()}`,
    })
    .returning();
  return { shop, personId, orderId: order.id, back: shopPath(shop.slug, "orders", order.id) };
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function holdAndRelease(orderId: string, collection: string) {
  const held = await holdCounterPaymentAction(form({ orderId, collection }));
  if (!held.ok) throw new Error(`hold refused: ${held.redirectTo}`);
  return { held, released: await releaseHeldSendAction(held.ticket.id) };
}

describe("record payment on a demo shop", () => {
  it.each(["cash", "card_machine"] as const)(
    "holds %s, records nothing until the release, then records it locally and never calls Stripe",
    async (collection) => {
      const { shop, personId, orderId, back } = await as({ demo: true });
      vi.mocked(recordDemoPaymentOnOpenOrder).mockResolvedValueOnce({
        ok: true,
        order: aCounterPaidOrder({ id: orderId, shopId: shop.id, collection }),
      });
      const held = await holdCounterPaymentAction(form({ orderId, collection }));
      expect(held).toMatchObject({ ok: true, collection });
      // The tap recorded nothing.
      expect(recordDemoPaymentOnOpenOrder).not.toHaveBeenCalled();
      if (!held.ok) throw new Error("expected a hold");
      const released = await releaseHeldSendAction(held.ticket.id);
      expect(released).toMatchObject({
        status: "done",
        outcome: { redirectTo: noticeUrl(back, "payment-recorded-demo") },
      });
      expect(recordDemoPaymentOnOpenOrder).toHaveBeenCalledWith(expect.anything(), {
        shopId: shop.id,
        orderId,
        actorPersonId: personId,
        collection,
        // The tap's time, not the release's.
        paidAt: expect.any(Date),
      });
      expect(recordPaymentOnOpenOrder).not.toHaveBeenCalled();
    },
  );

  it("holds cash without asking for a step-up (issue 4063)", async () => {
    const { orderId } = await as({ demo: true });
    vi.mocked(hasRequiredStepUp).mockResolvedValue(false);
    try {
      const held = await holdCounterPaymentAction(form({ orderId, collection: "cash" }));
      expect(held).toMatchObject({ ok: true, collection: "cash" });
      expect(hasRequiredStepUp).not.toHaveBeenCalled();
    } finally {
      vi.mocked(hasRequiredStepUp).mockResolvedValue(true);
    }
  });

  it("records nothing on Undo, and the release finds nothing to record", async () => {
    const { orderId } = await as({ demo: true });
    const held = await holdCounterPaymentAction(form({ orderId, collection: "cash" }));
    if (!held.ok) throw new Error("expected a hold");
    expect(await undoHeldSendAction(held.ticket.id)).toBe(true);
    expect(await releaseHeldSendAction(held.ticket.id)).toEqual({ status: "gone" });
    expect(recordDemoPaymentOnOpenOrder).not.toHaveBeenCalled();
    expect(recordPaymentOnOpenOrder).not.toHaveBeenCalled();
  });

  it("refuses a room charge with the demo note, before either path", async () => {
    const { orderId, back } = await as({ demo: true });
    expect(
      await redirectedTo(() =>
        recordRoomChargeAction(form({ orderId, collection: "room_charge", roomNumber: "412" })),
      ),
    ).toBe(noticeUrl(back, "demo-disabled"));
    expect(recordDemoPaymentOnOpenOrder).not.toHaveBeenCalled();
    expect(recordPaymentOnOpenOrder).not.toHaveBeenCalled();
  });

  it("holds no method but cash or the card machine", async () => {
    const { orderId, back } = await as({ demo: true });
    for (const collection of ["stripe_invoice", "room_charge", ""]) {
      expect(await holdCounterPaymentAction(form({ orderId, collection }))).toEqual({
        ok: false,
        redirectTo: noticeUrl(back, "payment-record-failed"),
      });
    }
  });

  it("says it failed when the demo write refuses", async () => {
    const { orderId, back } = await as({ demo: true });
    vi.mocked(recordDemoPaymentOnOpenOrder).mockResolvedValueOnce({
      ok: false,
      reason: "invalid",
    });
    const { released } = await holdAndRelease(orderId, "cash");
    expect(released).toMatchObject({
      outcome: { redirectTo: noticeUrl(back, "payment-record-failed") },
    });
  });
});

describe("record payment on a real shop", () => {
  it("takes the Stripe path at the release and never the demo one", async () => {
    const { orderId, back } = await as({ demo: false });
    vi.mocked(recordPaymentOnOpenOrder).mockResolvedValueOnce({
      ok: false,
      reason: "stripe_refused",
    });
    const { released } = await holdAndRelease(orderId, "cash");
    expect(released).toMatchObject({
      outcome: { redirectTo: noticeUrl(back, "payment-stripe-refused") },
    });
    expect(recordPaymentOnOpenOrder).toHaveBeenCalledOnce();
    expect(recordDemoPaymentOnOpenOrder).not.toHaveBeenCalled();
  });

  it("records a room charge on its confirm, and only a room charge", async () => {
    const { orderId, back } = await as({ demo: false });
    expect(
      await redirectedTo(() => recordRoomChargeAction(form({ orderId, collection: "cash" }))),
    ).toBe(noticeUrl(back, "payment-record-failed"));
    expect(recordPaymentOnOpenOrder).not.toHaveBeenCalled();
    vi.mocked(recordPaymentOnOpenOrder).mockResolvedValueOnce({
      ok: false,
      reason: "stripe_refused",
    });
    expect(
      await redirectedTo(() =>
        recordRoomChargeAction(form({ orderId, collection: "room_charge", roomNumber: "412" })),
      ),
    ).toBe(noticeUrl(back, "payment-stripe-refused"));
    expect(recordPaymentOnOpenOrder).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ collection: "room_charge", room: { number: "412", hotel: null } }),
    );
  });
});

async function paid() {
  const data = await as({ demo: true });
  await ctx.db
    .update(orders)
    .set({
      status: "paid",
      paidAt: nowDate(),
      collection: "card_machine",
      stripeAccountId: null,
      stripeCustomerId: null,
      stripeInvoiceId: null,
    })
    .where(eq(orders.id, data.orderId));
  return data;
}

describe("voiding an order paid at the counter", () => {
  it("queues the void for the integrations and sends it, once", async () => {
    const { shop, orderId, back } = await paid();
    vi.mocked(dispatchIntegrationsAfterResponse).mockClear();
    expect(await redirectedTo(() => voidCounterAction(form({ orderId })))).toBe(
      noticeUrl(back, "voided"),
    );
    const queued = () =>
      ctx.db
        .select({ eventType: integrationEvents.eventType })
        .from(integrationEvents)
        .where(and(eq(integrationEvents.shopId, shop.id), eq(integrationEvents.entityId, orderId)));
    expect(await queued()).toEqual([{ eventType: "order.voided" }]);
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);

    expect(await redirectedTo(() => voidCounterAction(form({ orderId })))).toBe(
      noticeUrl(back, "void-failed"),
    );
    expect(await queued()).toHaveLength(1);
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });
});

describe("countdown reconciliation after a hold is gone", () => {
  it("reads matching recorded payment without executing another collection", async () => {
    const { orderId, back } = await paid();
    vi.mocked(recordDemoPaymentOnOpenOrder).mockClear();
    vi.mocked(recordPaymentOnOpenOrder).mockClear();
    expect(await settledCounterPaymentHrefAction(orderId, "card_machine")).toBe(
      noticeUrl(back, "payment-recorded-demo"),
    );
    expect(await settledCounterPaymentHrefAction(orderId, "card_machine")).toBe(
      noticeUrl(back, "payment-recorded-demo"),
    );
    expect(recordDemoPaymentOnOpenOrder).not.toHaveBeenCalled();
    expect(recordPaymentOnOpenOrder).not.toHaveBeenCalled();
  });

  it("makes no success claim for an open, mismatched, missing or invalid order", async () => {
    const { orderId } = await as({ demo: true });
    expect(await settledCounterPaymentHrefAction(orderId, "card_machine")).toBeNull();
    await ctx.db
      .update(orders)
      .set({
        status: "paid",
        paidAt: nowDate(),
        collection: "card_machine",
        stripeAccountId: null,
        stripeCustomerId: null,
        stripeInvoiceId: null,
      })
      .where(eq(orders.id, orderId));
    expect(await settledCounterPaymentHrefAction(orderId, "cash")).toBeNull();
    expect(await settledCounterPaymentHrefAction(crypto.randomUUID(), "cash")).toBeNull();
    expect(await settledCounterPaymentHrefAction("invalid", "cash")).toBeNull();
  });

  it("does not expose another shop's paid order to an active staff member", async () => {
    const { orderId } = await paid();
    const [other] = await ctx.db
      .insert(shops)
      .values({ name: "Other counter", slug: "other-counter-reconcile", timezone: "UTC" })
      .returning();
    const [guest] = await ctx.db
      .insert(peopleWithRemoved)
      .values({ shopId: other.id, fullName: "Other Guest" })
      .returning();
    await ctx.db
      .update(orders)
      .set({ shopId: other.id, personId: guest.id, createdByPersonId: guest.id })
      .where(eq(orders.id, orderId));
    expect(await settledCounterPaymentHrefAction(orderId, "card_machine")).toBeNull();
  });

  it("rechecks live roles before reporting payment", async () => {
    const { orderId, personId } = await paid();
    await afterTheSessionGate(() =>
      ctx.db.delete(personRoles).where(eq(personRoles.personId, personId)),
    );
    expect(await settledCounterPaymentHrefAction(orderId, "card_machine")).toBeNull();
  });
});
