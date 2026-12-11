import { asc } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { startBookingCheckout } from "@/db/money/checkouts";
import { createOrder } from "@/db/money/orders";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookingPaymentEvents,
  checkoutsOfEitherPurpose,
  integrationEvents,
  orders,
  paymentDisputes,
  paymentOperationIntents,
  shopStripeAccounts,
  stripePayouts,
  stripeRefundFailures,
} from "@/db/schema";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { type HandledStripeEventType, stripeWebhookHandlers } from "./stripe-webhook-handlers";
import type { StripeWebhookEvent } from "./webhook";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));

const ctx = fileScopedShopContext();
const ACCOUNT = "acct_twice";
const PRICE_CENTS = 18_000;
const PAYMENT_INTENT = "pi_twice";

const MISSES = new Set([
  "malformed_payload",
  "missing_account",
  "session_not_found",
  "order_not_found",
  "refund_target_not_found",
  "dispute_target_not_found",
  "refund_failure_not_found",
  "refund_failure_not_recorded",
]);

const noSource: PaymentSourceLookup = {
  async findSource() {
    return { status: "none" };
  },
};

type Scene = { db: AppDb; sessionId: string; invoiceId: string };

async function scene(): Promise<Scene> {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: PRICE_CENTS,
  });
  const party = await createBookingParty(db, [
    { actor: "staff", shopId: shop.id, tripId: reef.id, fullName: "Twice", email: "t@example.com" },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const [seat] = party.bookings;
  const start = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: reef.id,
      bookingIds: [seat.bookingId],
      customerEmail: "t@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckout(),
  );
  if (!start.ok) throw new Error("checkout start failed");
  const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const order = await createOrder(
    db,
    {
      shopId: shop.id,
      personId: seat.personId,
      createdByPersonId: staff,
      lineItems: [
        { kind: "trip_fee", description: "Charter", quantity: 1, unitAmountCents: 9_000 },
      ],
    },
    {
      async createInvoice() {
        return {
          status: "created" as const,
          stripeCustomerId: "cus_twice",
          stripeInvoiceId: "in_twice",
          stripeStatus: "open",
          hostedInvoiceUrl: "https://invoice.stripe.com/i/in_twice",
          invoicePdfUrl: null,
          totalCents: 9_000,
          taxCents: 0,
        };
      },
      async markInvoicePaidOutOfBand() {
        return { status: "paid" as const };
      },
      async voidInvoice() {
        return { status: "voided" as const };
      },
      async refundInvoice() {
        return { status: "failed" as const };
      },
      async retrieveInvoice() {
        return { status: "failed" as const };
      },
      async resendInvoice() {
        return { status: "sent" as const };
      },
    },
  );
  if (!order.ok) throw new Error(`order failed: ${order.reason}`);
  return { db, sessionId: start.checkout.stripeSessionId, invoiceId: "in_twice" };
}

function stripeEvent(type: string, object: Record<string, unknown>): StripeWebhookEvent {
  return {
    id: `evt_${type}`,
    type,
    account: ACCOUNT,
    livemode: true,
    created: Math.floor(nowMs() / 1000),
    data: { object },
  } as StripeWebhookEvent;
}

function paidSession(sessionId: string) {
  return {
    id: sessionId,
    payment_status: "paid",
    amount_total: PRICE_CENTS,
    payment_intent: PAYMENT_INTENT,
    customer: "cus_twice",
  };
}

async function run(db: AppDb, event: StripeWebhookEvent, outcomes: string[] = []) {
  const type = event.type as HandledStripeEventType;
  return stripeWebhookHandlers[type]({
    db,
    event,
    occurredAt: new Date(nowMs()),
    expectedLivemode: true,
    sourceLookup: noSource,
    logOutcome: (outcome) => outcomes.push(outcome),
  });
}

async function settleSession(s: Scene) {
  await run(s.db, stripeEvent("checkout.session.completed", paidSession(s.sessionId)));
}

function dispute(status: string) {
  const now = Math.floor(nowMs() / 1000);
  return {
    id: "dp_twice",
    amount: PRICE_CENTS,
    currency: "usd",
    created: now - 3_600,
    status,
    reason: "fraudulent",
    payment_intent: PAYMENT_INTENT,
    evidence_details: { due_by: now + 7 * 86_400 },
  };
}

function payout(status: "paid" | "failed" | "canceled") {
  return {
    id: "po_twice",
    amount: 12_000,
    currency: "usd",
    arrival_date: Math.floor(nowMs() / 1000),
    status,
    automatic: true,
    failure_code: status === "paid" ? null : "account_closed",
  };
}

const deliveries: Record<HandledStripeEventType, (s: Scene) => Promise<StripeWebhookEvent>> = {
  "invoice.paid": async (s) =>
    stripeEvent("invoice.paid", { id: s.invoiceId, amount_paid: 9_000, currency: "usd" }),
  "invoice.voided": async (s) => stripeEvent("invoice.voided", { id: s.invoiceId }),
  "checkout.session.completed": async (s) =>
    stripeEvent("checkout.session.completed", paidSession(s.sessionId)),
  "checkout.session.async_payment_succeeded": async (s) =>
    stripeEvent("checkout.session.async_payment_succeeded", paidSession(s.sessionId)),
  "checkout.session.async_payment_failed": async (s) =>
    stripeEvent("checkout.session.async_payment_failed", { id: s.sessionId }),
  "checkout.session.expired": async (s) =>
    stripeEvent("checkout.session.expired", { id: s.sessionId }),
  "account.updated": async () =>
    stripeEvent("account.updated", {
      id: ACCOUNT,
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: true,
    }),
  "account.application.deauthorized": async () =>
    stripeEvent("account.application.deauthorized", { id: "ca_twice" }),
  "charge.refunded": async (s) => {
    await settleSession(s);
    return stripeEvent("charge.refunded", {
      id: "ch_twice",
      amount_refunded: 5_000,
      currency: "usd",
      payment_intent: PAYMENT_INTENT,
    });
  },
  "charge.refund.updated": async (s) => {
    await settleSession(s);
    await run(s.db, await deliveries["charge.refunded"](s));
    return stripeEvent("charge.refund.updated", {
      id: "re_twice",
      amount: 5_000,
      currency: "usd",
      status: "failed",
      failure_reason: "expired_or_canceled_card",
      payment_intent: PAYMENT_INTENT,
    });
  },
  "charge.dispute.created": async (s) => {
    await settleSession(s);
    return stripeEvent("charge.dispute.created", dispute("needs_response"));
  },
  "charge.dispute.updated": async (s) => {
    await settleSession(s);
    return stripeEvent("charge.dispute.updated", dispute("under_review"));
  },
  "charge.dispute.closed": async (s) => {
    await settleSession(s);
    return stripeEvent("charge.dispute.closed", dispute("lost"));
  },
  "payout.paid": async () => stripeEvent("payout.paid", payout("paid")),
  "payout.failed": async () => stripeEvent("payout.failed", payout("failed")),
  "payout.canceled": async () => stripeEvent("payout.canceled", payout("canceled")),
};

async function moneyState(db: AppDb) {
  return {
    checkouts: await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .orderBy(asc(checkoutsOfEitherPurpose.id)),
    orders: await db.select().from(orders).orderBy(asc(orders.id)),
    paymentEvents: await db
      .select()
      .from(bookingPaymentEvents)
      .orderBy(asc(bookingPaymentEvents.id)),
    accounts: await db.select().from(shopStripeAccounts).orderBy(asc(shopStripeAccounts.shopId)),
    disputes: await db.select().from(paymentDisputes).orderBy(asc(paymentDisputes.id)),
    payouts: await db.select().from(stripePayouts).orderBy(asc(stripePayouts.id)),
    refundFailures: await db
      .select()
      .from(stripeRefundFailures)
      .orderBy(asc(stripeRefundFailures.id)),
    intents: await db
      .select()
      .from(paymentOperationIntents)
      .orderBy(asc(paymentOperationIntents.id)),
    integrationEvents: await db.select().from(integrationEvents).orderBy(asc(integrationEvents.id)),
  };
}

describe("every Stripe webhook handler, replayed", () => {
  it.each(Object.keys(deliveries) as HandledStripeEventType[])(
    "%s leaves the same state when the same event runs twice",
    async (type) => {
      const s = await scene();
      const event = await deliveries[type](s);
      const outcomes: string[] = [];
      expect(await run(s.db, event, outcomes)).toBe("handled");
      expect(outcomes.filter((outcome) => MISSES.has(outcome))).toEqual([]);
      const once = await moneyState(s.db);
      expect(await run(s.db, event)).toBe("handled");
      expect(await moneyState(s.db)).toEqual(once);
    },
  );
});
