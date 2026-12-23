import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { integrationEvents, orders } from "@/db/schema";
import type {
  CreateInvoiceResult,
  InvoiceLookupResult,
  RefundInvoiceResult,
} from "@/lib/money/payments/invoicing";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { createOrder, markOrderVoidedByInvoiceId, refundOrder } from "./orders";
import {
  connectedShop,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "./orders.test-support";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

const fileCtx = fileScopedShopContext();
const orderContext = orderContextFor(fileCtx);

describe("orders", () => {
  // Security review finding: applyOrderUpdate's transition table must refuse
  // an illegal move, not just the ones each caller happens to guard against
  // today. voidOrder already required status === "open" before this fix; the
  // webhook-driven mark functions had no equivalent guard.
  it("queues order.voided when Stripe voids an open invoice, once", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    const result = await createOrder(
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
    if (!result.ok) throw new Error("expected order creation to succeed");

    expect((await markOrderVoidedByInvoiceId(db, invoiceIdOf(result.order)))?.status).toBe("void");
    // A redelivered invoice.voided queues nothing more.
    await markOrderVoidedByInvoiceId(db, invoiceIdOf(result.order));

    const events = await db
      .select()
      .from(integrationEvents)
      .where(
        and(
          eq(integrationEvents.shopId, shop.id),
          eq(integrationEvents.entityId, result.order.id),
          eq(integrationEvents.eventType, "order.voided"),
        ),
      );
    expect(events.map((event) => event.idempotencyKey)).toEqual([`order:${result.order.id}:void`]);
    expect(events[0]?.payload).toMatchObject({ status: "void" });
  });

  describe("applyOrderUpdate transition guard", () => {
    it("markOrderVoidedByInvoiceId on a paid order leaves it paid", async () => {
      const { db, shop, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const result = await createOrder(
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
      if (!result.ok) throw new Error("expected order creation to succeed");
      await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);

      // A replayed or out-of-order invoice.voided event must not flip an
      // already-paid order back to void.
      const voided = await markOrderVoidedByInvoiceId(db, invoiceIdOf(result.order));
      expect(voided?.status).toBe("paid");
      const [row] = await db.select().from(orders).where(eq(orders.id, result.order.id));
      expect(row?.status).toBe("paid");
      expect(row?.voidedAt).toBeNull();
      expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
        status: "paid",
      });
    });

    it("markOrderPaidByInvoiceId replayed after refundOrder leaves status refunded", async () => {
      const { db, shop, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const result = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          bookingId: entry.booking.id,
          lineItems,
        },
        fakeInvoicing({
          async retrieveInvoice(): Promise<InvoiceLookupResult> {
            return {
              status: "ok",
              invoice: {
                status: "paid",
                hostedInvoiceUrl: null,
                invoicePdfUrl: null,
                amountPaidCents: 22_000,
                totalCents: 22_000,
                taxCents: 0,
              },
            };
          },
          async refundInvoice(): Promise<RefundInvoiceResult> {
            return { status: "refunded", refundId: "re_1" };
          },
        }),
      );
      if (!result.ok) throw new Error("expected order creation to succeed");
      await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);
      const refunded = await refundOrder(db, shop.id, result.order.id, fakeInvoicing());
      expect(refunded?.status).toBe("refunded");

      // A delayed/duplicate delivery of the original "paid" event arrives
      // after the refund already went through.
      const replayed = await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);
      expect(replayed?.status).toBe("refunded");
      const [row] = await db.select().from(orders).where(eq(orders.id, result.order.id));
      expect(row?.status).toBe("refunded");
      expect(row?.amountPaidCents).toBe(0);
    });

    it("a replayed invoice.paid on an already-paid order is a no-op success", async () => {
      const { db, shop, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const result = await createOrder(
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
      if (!result.ok) throw new Error("expected order creation to succeed");
      const first = await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);
      expect(first?.status).toBe("paid");

      const replayed = await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);
      expect(replayed?.status).toBe("paid");
      expect(replayed?.paidAt?.getTime()).toBe(first?.paidAt?.getTime());
      expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
        status: "paid",
      });
    });

    // Defense-in-depth (security review finding): a webhook event whose
    // top-level `account` disagrees with the order's own connected account
    // is refused even though the invoice id alone already matched a row.
    it("refuses to mark an order paid or voided when the expected account doesn't match", async () => {
      const { db, shop, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const result = await createOrder(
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
      if (!result.ok) throw new Error("expected order creation to succeed");

      expect(
        await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000, "acct_evil"),
      ).toBeNull();
      expect(
        await markOrderVoidedByInvoiceId(db, invoiceIdOf(result.order), "acct_evil"),
      ).toBeNull();
      const [row] = await db.select().from(orders).where(eq(orders.id, result.order.id));
      expect(row?.status).toBe("open");

      // The real account still works.
      expect(
        (await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000, "acct_123"))?.status,
      ).toBe("paid");
    });
  });

  // CR-004: fault injection — simulate a crash between the order-status write
  // and the booking-payment cascade (as could happen before both were one
  // transaction) by forcing the order straight to "paid" without ever
  // writing the booking payment, then prove a replay of the same webhook
  // self-heals rather than short-circuiting on "already paid".
  it("replay repairs a booking payment left unwritten by a prior partial run", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing({
        async createInvoice(): Promise<CreateInvoiceResult> {
          return {
            status: "created",
            stripeCustomerId: "cus_partial",
            stripeInvoiceId: "in_partial",
            stripeStatus: "open", // created open, not paid — no cascade runs yet
            hostedInvoiceUrl: null,
            invoicePdfUrl: null,
            totalCents: 22_000,
            taxCents: 0,
          };
        },
      }),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();

    // A prior run got as far as flipping the order to "paid" but crashed
    // before the booking-payment write landed.
    await db
      .update(orders)
      .set({ status: "paid", paidAt: nowDate() })
      .where(eq(orders.id, result.order.id));
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();

    const replayed = await markOrderPaidByInvoiceId(db, "in_partial", 22_000);
    expect(replayed?.status).toBe("paid");
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "paid",
      providerRef: "in_partial",
    });
  });

  // CR-004: a duplicate or out-of-order webhook must never regress a booking
  // a human already refunded back to "paid".
  it("does not regress an already-refunded booking back to paid on a duplicate webhook", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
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
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);

    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "refunded",
      amountCents: 0,
      currency: "usd",
      provider: "stripe",
      providerRef: "re_manual",
    });

    // A delayed/duplicate delivery of the same "paid" event arrives late.
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 22_000);

    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "refunded",
      providerRef: "re_manual",
    });
  });
});
