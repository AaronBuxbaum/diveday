import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  integrationEvents,
  orderLineItems,
  orders,
  paymentOperationIntents,
  peopleWithRemoved,
  shops,
} from "@/db/schema";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  createOrder,
  maxLineItemUnitAmountCents,
  recordCounterOrder,
  refreshOrderStatus,
  refundOrder,
  resendOrderInvoice,
  voidCounterOrder,
  voidOrder,
} from "./orders";
import {
  connectedShop,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "./orders.test-support";

const fileCtx = fileScopedShopContext();
const orderContext = orderContextFor(fileCtx);

/**
 * Money taken at the counter, in cash or on the shop's own card machine (ADR
 * 20261009-counter-payments): written already paid, with no Stripe ids, and
 * refused by every Stripe operation.
 */
describe("counter orders", () => {
  /** A Stripe fake whose every call fails the test: a counter order never reaches Stripe. */
  function unreachableInvoicing(): InvoicingProvider {
    const fail = (): never => {
      throw new Error("a counter order must never reach Stripe");
    };
    return {
      createInvoice: fail,
      voidInvoice: fail,
      markInvoicePaidOutOfBand: fail,
      refundInvoice: fail,
      retrieveInvoice: fail,
      resendInvoice: fail,
    };
  }

  async function recorded(collection: "cash" | "card_machine" = "cash", { fresh = false } = {}) {
    const ctx = await orderContext({ fresh });
    const captain = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
    const result = await recordCounterOrder(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.entry.person.id,
      createdByPersonId: captain,
      collection,
      lineItems: [
        { kind: "rental", description: "BCD, two days", quantity: 2, unitAmountCents: 1_500 },
        { kind: "rental", description: "Regulator", quantity: 1, unitAmountCents: 2_000 },
      ],
    });
    if (!result.ok) throw new Error("expected the counter order to be recorded");
    return { ...ctx, captain, order: result.order };
  }

  it("writes a paid order summing its lines, with no Stripe ids, recorded by any staff member", async () => {
    // A captain, not an owner: taking cash at the counter is day work (H-20260724-initial-gear-policy-sizing).
    const { db, shop, order } = await recorded("card_machine");
    expect(order).toMatchObject({
      shopId: shop.id,
      status: "paid",
      collection: "card_machine",
      totalCents: 5_000,
      amountPaidCents: 5_000,
      taxCents: 0,
      bookingId: null,
      stripeAccountId: null,
      stripeCustomerId: null,
      stripeInvoiceId: null,
      currency: "usd",
    });
    expect(order.paidAt).toBeInstanceOf(Date);
    expect(order.finalizedAt).toBeInstanceOf(Date);

    const lines = await db
      .select()
      .from(orderLineItems)
      .where(eq(orderLineItems.orderId, order.id));
    expect(lines.map((line) => line.quantity * line.unitAmountCents).sort()).toEqual([
      2_000, 3_000,
    ]);

    const events = await db
      .select()
      .from(integrationEvents)
      .where(and(eq(integrationEvents.shopId, shop.id), eq(integrationEvents.entityId, order.id)));
    expect(events.map((event) => [event.eventType, event.idempotencyKey])).toEqual([
      ["order.paid", `order:${order.id}:paid`],
    ]);
  });

  it("refuses a payer from another shop, a non-staff recorder, and lines createOrder would refuse", async () => {
    const { db, shop, entry, staff } = await orderContext();
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-counter-shop", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("shop insert failed");
    const [stranger] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Someone Else" })
      .returning();
    if (!stranger) throw new Error("person insert failed");
    const valid = [
      { kind: "rental" as const, description: "Fins", quantity: 1, unitAmountCents: 800 },
    ];
    const base = {
      shopId: shop.id,
      personId: entry.person.id,
      createdByPersonId: staff,
      collection: "cash" as const,
      lineItems: valid,
    };
    const invalid = { ok: false, reason: "invalid" };

    expect(await recordCounterOrder(db, { ...base, personId: stranger.id })).toEqual(invalid);
    // A diver is a person at the shop, not a member of its staff.
    expect(await recordCounterOrder(db, { ...base, createdByPersonId: entry.person.id })).toEqual(
      invalid,
    );
    expect(await recordCounterOrder(db, { ...base, lineItems: [] })).toEqual(invalid);
    expect(
      await recordCounterOrder(db, { ...base, lineItems: [{ ...valid[0], quantity: 0 }] }),
    ).toEqual(invalid);
    expect(
      await recordCounterOrder(db, { ...base, lineItems: [{ ...valid[0], unitAmountCents: -1 }] }),
    ).toEqual(invalid);
    expect(
      await recordCounterOrder(db, {
        ...base,
        lineItems: [{ ...valid[0], unitAmountCents: maxLineItemUnitAmountCents("usd") + 1 }],
      }),
    ).toEqual(invalid);
    expect(
      await recordCounterOrder(db, {
        ...base,
        // A hand-posted value outside the two counter methods.
        collection: "stripe_invoice" as unknown as "cash",
      }),
    ).toEqual(invalid);
    // Only rental lines, and never a package's credits under the any-staff gate.
    expect(
      await recordCounterOrder(db, { ...base, lineItems: [{ ...valid[0], kind: "dive_package" }] }),
    ).toEqual(invalid);
    expect(
      await recordCounterOrder(db, {
        ...base,
        lineItems: [{ ...valid[0], packageId: "00000000-0000-4000-8000-000000000000" }],
      }),
    ).toEqual(invalid);

    const written = await db.select().from(orders).where(eq(orders.collection, "cash"));
    expect(written).toEqual([]);
  });

  it("is refused by every Stripe operation without reaching Stripe", async () => {
    const { db, shop, order } = await recorded();
    const invoicing = unreachableInvoicing();

    expect(await refundOrder(db, shop.id, order.id, invoicing)).toEqual({
      status: "not_invoiced",
    });
    // Refused before a refund attempt is recorded, so nothing is left to reconcile.
    const intents = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.orderId, order.id));
    expect(intents).toEqual([]);
    expect(await resendOrderInvoice(db, shop.id, order.id, invoicing)).toEqual({
      status: "not_open",
    });
    expect(await refreshOrderStatus(db, shop.id, order.id, invoicing)).toBeNull();
    expect(await voidOrder(db, shop.id, order.id, invoicing)).toBeNull();

    const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(row).toMatchObject({ status: "paid", amountPaidCents: 5_000 });
  });

  it("is held to its Stripe ids by the database: none on a counter order, all three on an invoice", async () => {
    // Its own database: the first refusal aborts the transaction it runs in, and
    // inside the shared one the second would be refused for that reason instead.
    const { db, order } = await recorded("cash", { fresh: true });
    await expect(
      db.update(orders).set({ stripeInvoiceId: "in_forged" }).where(eq(orders.id, order.id)),
    ).rejects.toThrow();
    await expect(
      db.update(orders).set({ collection: "stripe_invoice" }).where(eq(orders.id, order.id)),
    ).rejects.toThrow();
  });

  it("voids for an owner or manager only, zeroing the paid amount", async () => {
    const { db, shop, staff, captain, order } = await recorded();

    expect(
      await voidCounterOrder(db, { shopId: shop.id, orderId: order.id, actorPersonId: captain }),
    ).toEqual({ ok: false, reason: "not_authorized" });

    const voided = await voidCounterOrder(db, {
      shopId: shop.id,
      orderId: order.id,
      actorPersonId: staff,
    });
    if (!voided.ok) throw new Error("expected the void to succeed");
    expect(voided.order).toMatchObject({ status: "void", amountPaidCents: 0, totalCents: 5_000 });
    expect(voided.order.voidedAt).toBeInstanceOf(Date);
    // The accounting integrations hear about it in the same transaction.
    const events = await db
      .select()
      .from(integrationEvents)
      .where(and(eq(integrationEvents.shopId, shop.id), eq(integrationEvents.entityId, order.id)));
    expect(events.map((event) => [event.eventType, event.idempotencyKey])).toEqual([
      ["order.paid", `order:${order.id}:paid`],
      ["order.voided", `order:${order.id}:void`],
    ]);

    // Once void, it is not voided again.
    expect(
      await voidCounterOrder(db, { shopId: shop.id, orderId: order.id, actorPersonId: staff }),
    ).toEqual({ ok: false, reason: "not_voidable" });
    // Another shop's id finds nothing.
    expect(
      await voidCounterOrder(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        orderId: order.id,
        actorPersonId: staff,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
  });

  it("will not void a Stripe-invoiced order locally", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    const created = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing(),
    );
    if (!created.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(created.order), created.order.totalCents);

    expect(
      await voidCounterOrder(db, {
        shopId: shop.id,
        orderId: created.order.id,
        actorPersonId: staff,
      }),
    ).toEqual({ ok: false, reason: "not_voidable" });
    const [row] = await db.select().from(orders).where(eq(orders.id, created.order.id));
    expect(row?.status).toBe("paid");
  });
});
