import { beforeEach, describe, expect, it, vi } from "vitest";
import { nowMs } from "@/lib/time/clock";
import {
  eventPayload,
  FAKE_DB,
  secret,
  signedHeader,
  webhookRequest,
} from "./webhook-request.test-support";

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/money/checkouts", () => ({
  markCheckoutPaidBySessionId: vi.fn(),
  markCheckoutExpiredBySessionId: vi.fn(),
  markCheckoutPaymentFailedBySessionId: vi.fn(),
  recordCheckoutStripeCustomer: vi.fn(),
  recordCheckoutPaymentIntent: vi.fn(),
}));
vi.mock("@/db/money/orders", () => ({
  applyInvoicePaid: vi.fn(),
  markOrderVoidedByInvoiceId: vi.fn(),
  recordOrderPaymentIntent: vi.fn(),
}));
vi.mock("@/db/money/refunds", () => ({ recordStripeChargeRefund: vi.fn() }));
vi.mock("@/features/money/refund-failures", () => ({
  recordStripeRefundFailure: vi.fn(),
}));
vi.mock("@/features/money/payment-disputes", () => ({ recordStripeDispute: vi.fn() }));
vi.mock("@/features/money/payouts/store", () => ({
  recordStripePayout: vi.fn(),
  summarizeStripePayout: vi.fn(),
}));
// A paid payout's summary runs after the response; the tests run what was handed over.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/features/money/stripe-restricted", () => ({
  tellOwnersPaymentsRestricted: vi.fn(),
}));
vi.mock("@/db/money/stripe-accounts", () => ({
  applyStripeAccountStatus: vi.fn(),
  disconnectShopStripeAccount: vi.fn(),
  stripeAccountHolder: vi.fn(),
}));
vi.mock("@/features/platform/webhook-events", () => ({
  claimStripeWebhookEvent: vi.fn(),
  hasNewerAccountUpdate: vi.fn(),
  releaseStripeWebhookEventClaim: vi.fn(),
}));
// The routes report only where a DSN is configured; the suite runs without one.
vi.mock("@/features/platform/sentry-dsn", () => ({
  SENTRY_DSN: "https://key@sentry.invalid/1",
}));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const { getDb } = await import("@/db/client");
const {
  markCheckoutPaidBySessionId,
  markCheckoutExpiredBySessionId,
  markCheckoutPaymentFailedBySessionId,
  recordCheckoutPaymentIntent,
  recordCheckoutStripeCustomer,
} = await import("@/db/money/checkouts");
const { applyInvoicePaid, markOrderVoidedByInvoiceId, recordOrderPaymentIntent } = await import(
  "@/db/money/orders"
);
const { recordStripeChargeRefund } = await import("@/db/money/refunds");
const { recordStripeRefundFailure } = await import("@/features/money/refund-failures");
const { recordStripeDispute } = await import("@/features/money/payment-disputes");
const { recordStripePayout, summarizeStripePayout } = await import(
  "@/features/money/payouts/store"
);
const { after } = await import("next/server");
const { applyStripeAccountStatus, disconnectShopStripeAccount } = await import(
  "@/db/money/stripe-accounts"
);
const { claimStripeWebhookEvent, hasNewerAccountUpdate, releaseStripeWebhookEventClaim } =
  await import("@/features/platform/webhook-events");
const Sentry = await import("@sentry/nextjs");
const { POST } = await import("./route");

const FAKE_CHECKOUT = { id: "checkout_1" };

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
  vi.mocked(getDb).mockResolvedValue(FAKE_DB as never);
  vi.mocked(markCheckoutPaidBySessionId)
    .mockReset()
    .mockResolvedValue(FAKE_CHECKOUT as never);
  vi.mocked(markCheckoutExpiredBySessionId)
    .mockReset()
    .mockResolvedValue(FAKE_CHECKOUT as never);
  vi.mocked(markCheckoutPaymentFailedBySessionId)
    .mockReset()
    .mockResolvedValue(FAKE_CHECKOUT as never);
  vi.mocked(applyInvoicePaid).mockReset().mockResolvedValue({ status: "not_found" });
  vi.mocked(markOrderVoidedByInvoiceId).mockReset();
  vi.mocked(applyStripeAccountStatus)
    .mockReset()
    .mockResolvedValue({ account: null, newlyRestricted: false });
  vi.mocked(disconnectShopStripeAccount).mockReset();
  vi.mocked(recordCheckoutStripeCustomer).mockReset().mockResolvedValue(true);
  vi.mocked(recordCheckoutPaymentIntent).mockReset().mockResolvedValue(true);
  vi.mocked(recordOrderPaymentIntent).mockReset().mockResolvedValue(true);
  vi.mocked(recordStripeChargeRefund).mockReset();
  vi.mocked(recordStripeDispute).mockReset();
  vi.mocked(recordStripePayout).mockReset();
  vi.mocked(summarizeStripePayout).mockReset();
  vi.mocked(after).mockReset();
  vi.mocked(claimStripeWebhookEvent).mockReset().mockResolvedValue(true);
  vi.mocked(hasNewerAccountUpdate).mockReset().mockResolvedValue(false);
  vi.mocked(releaseStripeWebhookEventClaim).mockReset().mockResolvedValue(true);
  vi.mocked(Sentry.captureException).mockReset();
});

describe("POST /api/webhooks/stripe — event dispatch", () => {
  function post(event: Record<string, unknown>) {
    const payload = eventPayload(event);
    const header = signedHeader(payload, Math.floor(nowMs() / 1000));
    return POST(webhookRequest(payload, header));
  }

  it("invoice.paid marks the order paid with the amount from the invoice", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.paid",
      data: {
        object: { id: "in_123", amount_paid: 4500, total_tax_amounts: [{ amount: 450 }] },
      },
    });
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).toHaveBeenCalledWith(FAKE_DB, {
      stripeInvoiceId: "in_123",
      amountPaidCents: 4500,
      expectedAccountId: undefined,
      taxCents: 450,
    });
  });

  it("invoice.paid defaults amount to 0 when Stripe omits it", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.paid",
      data: { object: { id: "in_123" } },
    });
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).toHaveBeenCalledWith(FAKE_DB, {
      stripeInvoiceId: "in_123",
      amountPaidCents: 0,
      expectedAccountId: undefined,
      taxCents: null,
    });
  });

  it("invoice.voided marks the order void, on the event's own account", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.voided",
      account: "acct_123",
      data: { object: { id: "in_123" } },
    });
    expect(response.status).toBe(200);
    expect(markOrderVoidedByInvoiceId).toHaveBeenCalledWith(FAKE_DB, "in_123", "acct_123");
  });

  // Security review: with no account to cross-check, an invoice id alone
  // could name any shop's order, so nothing is voided.
  it("invoice.voided without an account voids nothing", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.voided",
      data: { object: { id: "in_123" } },
    });
    expect(response.status).toBe(200);
    expect(markOrderVoidedByInvoiceId).not.toHaveBeenCalled();
  });

  it("invoice.paid passes the event's top-level account through for the row's own cross-check", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.paid",
      account: "acct_123",
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).toHaveBeenCalledWith(FAKE_DB, {
      stripeInvoiceId: "in_123",
      amountPaidCents: 4500,
      expectedAccountId: "acct_123",
      taxCents: null,
    });
  });

  it("checkout.session.completed does NOT mark paid when payment_status is unpaid (async payment pending)", async () => {
    const response = await post({
      id: "evt_1",
      type: "checkout.session.completed",
      data: { object: { id: "cs_123", payment_status: "unpaid" } },
    });
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
  });

  // PAY-L1. Previously this event fell through to `unhandled_event_type`,
  // leaving a delayed-notification payment's checkout `pending` forever.
  it("checkout.session.async_payment_failed releases the checkout's pending state", async () => {
    const response = await post({
      id: "evt_1",
      type: "checkout.session.async_payment_failed",
      account: "acct_shop",
      data: { object: { id: "cs_123" } },
    });
    expect(response.status).toBe(200);
    expect(markCheckoutPaymentFailedBySessionId).toHaveBeenCalledWith(
      FAKE_DB,
      "cs_123",
      "acct_shop",
    );
    // Never a payment-side write, and never the paid path.
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
  });

  // Idempotency at the route level: the db helper returns null for a row that
  // is no longer `pending` (already failed, already completed, already
  // expired). The route must answer 200 and change nothing else — a non-2xx
  // would make Stripe retry a genuinely-handled event forever.
  it("checkout.session.async_payment_failed is a quiet 200 when nothing is left to release", async () => {
    vi.mocked(markCheckoutPaymentFailedBySessionId).mockResolvedValue(null);
    const response = await post({
      id: "evt_replay",
      type: "checkout.session.async_payment_failed",
      data: { object: { id: "cs_already_settled" } },
    });
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(releaseStripeWebhookEventClaim).not.toHaveBeenCalled();
  });

  it("checkout.session.async_payment_failed ignores a malformed payload", async () => {
    const response = await post({
      id: "evt_1",
      type: "checkout.session.async_payment_failed",
      data: { object: {} },
    });
    expect(response.status).toBe(200);
    expect(markCheckoutPaymentFailedBySessionId).not.toHaveBeenCalled();
  });

  it("checkout.session.expired marks the checkout expired", async () => {
    const response = await post({
      id: "evt_1",
      type: "checkout.session.expired",
      data: { object: { id: "cs_123" } },
    });
    expect(response.status).toBe(200);
    expect(markCheckoutExpiredBySessionId).toHaveBeenCalledWith(FAKE_DB, "cs_123", undefined);
  });

  // Issue #1621. Stripe creates a Customer `if_required`, so the id appears on
  // a settled (or attempted-settlement) session and never on an abandoned one.
  // Recording it is what lets diver erasure raise an obligation against a
  // `cus_...` that actually exists, instead of quietly promising a deletion it
  // has no handle for.
  describe("the Customer object a session leaves behind", () => {
    it("records it on every checkout.session event that carries one", async () => {
      for (const type of [
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed",
        "checkout.session.expired",
      ]) {
        vi.mocked(recordCheckoutStripeCustomer).mockClear();
        const response = await post({
          id: `evt_${type}`,
          type,
          data: {
            object: { id: "cs_123", payment_status: "paid", customer: "cus_diver" },
          },
          account: "acct_123",
        });
        expect(response.status).toBe(200);
        expect(recordCheckoutStripeCustomer).toHaveBeenCalledWith(FAKE_DB, {
          stripeSessionId: "cs_123",
          stripeCustomerId: "cus_diver",
          expectedAccountId: "acct_123",
        });
      }
    });

    it("records nothing when Stripe created no Customer for the session", async () => {
      const response = await post({
        id: "evt_1",
        type: "checkout.session.expired",
        data: { object: { id: "cs_123", customer: null } },
      });
      expect(response.status).toBe(200);
      // Null is "no object exists", so raising nothing is the honest answer —
      // an obligation against an id nobody has is noise an owner cannot
      // discharge.
      expect(recordCheckoutStripeCustomer).not.toHaveBeenCalled();
    });

    it("reads an expanded Customer object as its id", async () => {
      const response = await post({
        id: "evt_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_123",
            payment_status: "paid",
            customer: { id: "cus_expanded", object: "customer" },
          },
        },
      });
      expect(response.status).toBe(200);
      expect(recordCheckoutStripeCustomer).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ stripeCustomerId: "cus_expanded" }),
      );
    });

    // The recorder runs before the status dispatch, so a failure there must
    // never swallow the settlement it precedes.
    it("still settles the checkout when recording the Customer throws", async () => {
      vi.mocked(recordCheckoutStripeCustomer).mockRejectedValue(new Error("stripe customer write"));
      const response = await post({
        id: "evt_1",
        type: "checkout.session.completed",
        data: { object: { id: "cs_123", payment_status: "paid", customer: "cus_diver" } },
      });
      expect(response.status).toBe(200);
      expect(markCheckoutPaidBySessionId).toHaveBeenCalled();
    });
  });

  it("account.updated sets the shop's charges/payouts/details status", async () => {
    const response = await post({
      id: "evt_1",
      type: "account.updated",
      data: {
        object: {
          id: "acct_123",
          charges_enabled: true,
          payouts_enabled: false,
          details_submitted: true,
        },
      },
    });
    expect(response.status).toBe(200);
    expect(applyStripeAccountStatus).toHaveBeenCalledWith(FAKE_DB, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: true,
    });
  });

  it("account.updated tells the owners when it is the write that turned payments off", async () => {
    const { tellOwnersPaymentsRestricted } = await import("@/features/money/stripe-restricted");
    const restrictedAt = new Date("2026-10-14T12:00:00Z");
    vi.mocked(tellOwnersPaymentsRestricted).mockReset();
    vi.mocked(applyStripeAccountStatus).mockResolvedValueOnce({
      account: { shopId: "shop-1", paymentsRestrictedAt: restrictedAt } as never,
      newlyRestricted: true,
    });
    const restricted = {
      type: "account.updated",
      data: {
        object: {
          id: "acct_123",
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: true,
        },
      },
    };
    expect((await post({ id: "evt_restricted", ...restricted })).status).toBe(200);
    expect(tellOwnersPaymentsRestricted).toHaveBeenCalledWith(FAKE_DB, {
      shopId: "shop-1",
      restrictedAt,
    });

    // The same state again claims nothing, so nobody is told twice.
    vi.mocked(tellOwnersPaymentsRestricted).mockClear();
    expect((await post({ id: "evt_restricted_again", ...restricted })).status).toBe(200);
    expect(tellOwnersPaymentsRestricted).not.toHaveBeenCalled();
  });

  it("account.updated passes the account's own currency through, not a hardcoded usd (task 60)", async () => {
    const response = await post({
      id: "evt_2",
      type: "account.updated",
      data: {
        object: {
          id: "acct_123",
          charges_enabled: true,
          payouts_enabled: false,
          details_submitted: true,
          default_currency: "eur",
        },
      },
    });
    expect(response.status).toBe(200);
    expect(applyStripeAccountStatus).toHaveBeenCalledWith(FAKE_DB, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: true,
      defaultCurrency: "eur",
    });
  });

  it("account.application.deauthorized disconnects the shop's account by the event's top-level account field", async () => {
    const response = await post({
      id: "evt_1",
      type: "account.application.deauthorized",
      account: "acct_123",
      created: 1_700_000_000,
      data: { object: {} },
    });
    expect(response.status).toBe(200);
    // Ordered against Stripe's own creation time, so a redelivery landing after
    // the owner has reconnected cannot cut a live account off (PAY-M1's second
    // half: the claim really is released and this handler really is re-reached).
    expect(disconnectShopStripeAccount).toHaveBeenCalledWith(FAKE_DB, "acct_123", {
      deauthorizedAt: new Date(1_700_000_000 * 1000),
    });
  });

  it("account.application.deauthorized is a quiet 200 when the shop has since reconnected", async () => {
    // The db call refuses a deauthorization older than the connection it names
    // and hands back the still-connected row; the route must read that as a
    // handled no-op, not as a failure Stripe should retry.
    vi.mocked(disconnectShopStripeAccount).mockResolvedValue({
      stripeAccountId: "acct_123",
      disconnectedAt: null,
    } as never);
    const response = await post({
      id: "evt_stale_deauth",
      type: "account.application.deauthorized",
      account: "acct_123",
      created: 1_700_000_000,
      data: { object: {} },
    });
    expect(response.status).toBe(200);
  });

  it("account.application.deauthorized does nothing if the event has no account field", async () => {
    const response = await post({
      id: "evt_1",
      type: "account.application.deauthorized",
      data: { object: {} },
    });
    expect(response.status).toBe(200);
    expect(disconnectShopStripeAccount).not.toHaveBeenCalled();
  });

  describe("money reversed outside DiveDay (ADR 20261009-stripe-reversals-reach-diveday)", () => {
    const refundEvent = (object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      id: "evt_refund",
      type: "charge.refunded",
      account: "acct_1",
      data: { object: { id: "ch_1", amount_refunded: 6_000, ...object } },
      ...extra,
    });

    it("charge.refunded hands Stripe's cumulative figure and the PaymentIntent over", async () => {
      vi.mocked(recordStripeChargeRefund).mockResolvedValue({ status: "checkout_refunded" });
      const response = await post(refundEvent({ payment_intent: "pi_1" }));
      expect(response.status).toBe(200);
      expect(recordStripeChargeRefund).toHaveBeenCalledWith(
        FAKE_DB,
        {
          stripeAccountId: "acct_1",
          paymentIntentId: "pi_1",
          amountRefundedCents: 6_000,
          chargeId: "ch_1",
          occurredAt: expect.any(Date),
        },
        expect.anything(),
      );
    });

    it("charge.refunded reads an expanded PaymentIntent as its id", async () => {
      vi.mocked(recordStripeChargeRefund).mockResolvedValue({ status: "already_recorded" });
      await post(refundEvent({ payment_intent: { id: "pi_2" } }));
      expect(recordStripeChargeRefund).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ paymentIntentId: "pi_2" }),
        expect.anything(),
      );
    });

    it("charge.refunded with no PaymentIntent, or no account, records nothing", async () => {
      expect((await post(refundEvent({ payment_intent: null }))).status).toBe(200);
      expect(
        (await post(refundEvent({ payment_intent: "pi_1" }, { id: "evt_r2", account: undefined })))
          .status,
      ).toBe(200);
      expect(recordStripeChargeRefund).not.toHaveBeenCalled();
    });

    it("a deferred refund answers 503 and gives its claim back, without paging anyone", async () => {
      vi.mocked(recordStripeChargeRefund).mockResolvedValue({ status: "deferred" });
      const response = await post(refundEvent({ payment_intent: "pi_1" }));
      // Non-2xx so Stripe delivers it again; the claim released so that
      // delivery reaches the handler instead of reading as a duplicate.
      expect(response.status).toBe(503);
      expect(releaseStripeWebhookEventClaim).toHaveBeenCalledWith(FAKE_DB, "evt_refund");
      expect(Sentry.captureException).not.toHaveBeenCalled();
    });

    it("charge.refund.updated hands the refund, its status and its PaymentIntent over (issue 2291)", async () => {
      vi.mocked(recordStripeRefundFailure).mockResolvedValue({ status: "reversed" });
      const response = await post({
        id: "evt_refund_failed",
        type: "charge.refund.updated",
        account: "acct_1",
        data: {
          object: {
            id: "re_1",
            amount: 6_000,
            currency: "usd",
            status: "failed",
            failure_reason: "expired_or_canceled_card",
            payment_intent: { id: "pi_1" },
            charge: "ch_1",
          },
        },
      });
      expect(response.status).toBe(200);
      expect(recordStripeRefundFailure).toHaveBeenCalledWith(
        FAKE_DB,
        {
          stripeAccountId: "acct_1",
          paymentIntentId: "pi_1",
          refund: {
            id: "re_1",
            amountCents: 6_000,
            currency: "usd",
            status: "failed",
            failureReason: "expired_or_canceled_card",
          },
          occurredAt: expect.any(Date),
        },
        expect.anything(),
      );
    });

    it("charge.refund.updated stores a failure reason Stripe never documented as `unknown`, not its text", async () => {
      vi.mocked(recordStripeRefundFailure).mockResolvedValue({ status: "reversed" });
      const object = {
        id: "re_9",
        amount: 100,
        currency: "usd",
        status: "failed",
        payment_intent: "pi_1",
      };
      await post({
        id: "evt_rf_odd",
        type: "charge.refund.updated",
        account: "acct_1",
        data: { object: { ...object, failure_reason: "call Jane Doe on +1 555 0100" } },
      });
      await post({
        id: "evt_rf_none",
        type: "charge.refund.updated",
        account: "acct_1",
        data: { object },
      });
      const reasons = vi
        .mocked(recordStripeRefundFailure)
        .mock.calls.map(([, input]) => input.refund.failureReason);
      expect(reasons).toEqual(["unknown", null]);
    });

    it("charge.refund.updated with no account or no PaymentIntent records nothing", async () => {
      const refund = { id: "re_2", amount: 100, currency: "usd", status: "failed" };
      await post({
        id: "evt_rf2",
        type: "charge.refund.updated",
        data: { object: { ...refund, payment_intent: "pi_1" } },
      });
      await post({
        id: "evt_rf3",
        type: "charge.refund.updated",
        account: "acct_1",
        data: { object: { ...refund, payment_intent: null } },
      });
      expect(recordStripeRefundFailure).not.toHaveBeenCalled();
    });

    it("charge.dispute.* passes the dispute, its deadline and the event's own time", async () => {
      vi.mocked(recordStripeDispute).mockResolvedValue({ status: "not_found" });
      const created = 1_800_000_000;
      const response = await post({
        id: "evt_dispute",
        type: "charge.dispute.created",
        account: "acct_1",
        created: created + 60,
        data: {
          object: {
            id: "dp_1",
            amount: 18_000,
            currency: "usd",
            created,
            status: "needs_response",
            reason: "fraudulent",
            payment_intent: "pi_1",
            evidence_details: { due_by: created + 86_400 },
          },
        },
      });
      expect(response.status).toBe(200);
      expect(recordStripeDispute).toHaveBeenCalledWith(
        FAKE_DB,
        {
          stripeAccountId: "acct_1",
          eventType: "charge.dispute.created",
          occurredAt: new Date((created + 60) * 1000),
          dispute: {
            id: "dp_1",
            paymentIntentId: "pi_1",
            amountCents: 18_000,
            currency: "usd",
            reason: "fraudulent",
            status: "needs_response",
            evidenceDueBy: new Date((created + 86_400) * 1000),
            createdAt: new Date(created * 1000),
          },
        },
        expect.anything(),
      );
    });

    it("payout.paid passes the payout, its arrival day and the event's own account and time", async () => {
      vi.mocked(recordStripePayout).mockResolvedValue({ status: "not_found" });
      const created = 1_800_000_000;
      const response = await post({
        id: "evt_payout",
        type: "payout.paid",
        account: "acct_1",
        created,
        data: {
          object: {
            id: "po_1",
            amount: 184_200,
            currency: "usd",
            arrival_date: created - 3_600,
            status: "paid",
            automatic: true,
            failure_code: null,
          },
        },
      });
      expect(response.status).toBe(200);
      expect(recordStripePayout).toHaveBeenCalledWith(FAKE_DB, {
        stripeAccountId: "acct_1",
        occurredAt: new Date(created * 1000),
        payout: {
          id: "po_1",
          amountCents: 184_200,
          currency: "usd",
          status: "paid",
          arrivalDate: new Date((created - 3_600) * 1000),
          automatic: true,
          failureCode: null,
        },
      });
    });

    it("a payout with no connected account, or a malformed one, changes nothing", async () => {
      const object = {
        id: "po_1",
        amount: 100,
        currency: "usd",
        arrival_date: 1_800_000_000,
        status: "failed",
        failure_code: "account_closed",
      };
      expect(
        (await post({ id: "evt_po_noacct", type: "payout.failed", data: { object } })).status,
      ).toBe(200);
      expect(
        (
          await post({
            id: "evt_po_bad",
            type: "payout.failed",
            account: "acct_1",
            data: { object: { id: "po_1", amount: "lots" } },
          })
        ).status,
      ).toBe(200);
      expect(recordStripePayout).not.toHaveBeenCalled();
    });

    it("refuses a payout whose status is neither paid nor failed, or whose amount is negative", async () => {
      const object = {
        id: "po_1",
        amount: 100,
        currency: "usd",
        arrival_date: 1_800_000_000,
        status: "paid",
        automatic: true,
      };
      expect(
        (
          await post({
            id: "evt_po_pending",
            type: "payout.paid",
            account: "acct_1",
            data: { object: { ...object, status: "pending" } },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await post({
            id: "evt_po_negative",
            type: "payout.paid",
            account: "acct_1",
            data: { object: { ...object, amount: -100 } },
          })
        ).status,
      ).toBe(200);
      expect(recordStripePayout).not.toHaveBeenCalled();
    });

    it("hands no PaymentIntent to an order paid at the counter, and passes the out-of-band flag", async () => {
      vi.mocked(applyInvoicePaid).mockResolvedValue({
        status: "counter",
        order: { id: "order_1" },
      } as never);
      const response = await post({
        id: "evt_pi_counter",
        type: "invoice.paid",
        account: "acct_1",
        data: {
          object: {
            id: "in_1",
            amount_paid: 100,
            paid_out_of_band: true,
            payments: { data: [{ is_default: false, payment: { payment_intent: "pi_declined" } }] },
          },
        },
      });
      expect(response.status).toBe(200);
      expect(applyInvoicePaid).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ stripeInvoiceId: "in_1", paidOutOfBand: true }),
      );
      expect(recordOrderPaymentIntent).not.toHaveBeenCalled();
    });

    it("waits, without paging anyone, while a counter claim on the invoice is in flight", async () => {
      vi.mocked(applyInvoicePaid).mockResolvedValue({ status: "deferred" });
      const response = await post({
        id: "evt_inv_defer",
        type: "invoice.paid",
        account: "acct_1",
        data: { object: { id: "in_1", amount_paid: 100 } },
      });
      expect(response.status).toBe(503);
      expect(releaseStripeWebhookEventClaim).toHaveBeenCalledWith(FAKE_DB, "evt_inv_defer");
      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(recordOrderPaymentIntent).not.toHaveBeenCalled();
    });

    it("records the PaymentIntent a settling session and a paid invoice name", async () => {
      vi.mocked(applyInvoicePaid).mockResolvedValue({
        status: "settled",
        order: { id: "order_1" },
      } as never);
      await post({
        id: "evt_pi_invoice",
        type: "invoice.paid",
        account: "acct_1",
        data: {
          object: {
            id: "in_1",
            amount_paid: 100,
            payments: { data: [{ is_default: true, payment: { payment_intent: "pi_inv" } }] },
          },
        },
      });
      expect(recordOrderPaymentIntent).toHaveBeenCalledWith(FAKE_DB, {
        stripeInvoiceId: "in_1",
        paymentIntentId: "pi_inv",
        expectedAccountId: "acct_1",
      });

      await post({
        id: "evt_pi_session",
        type: "checkout.session.completed",
        account: "acct_1",
        data: { object: { id: "cs_1", payment_status: "paid", payment_intent: "pi_cs" } },
      });
      expect(recordCheckoutPaymentIntent).toHaveBeenCalledWith(FAKE_DB, {
        stripeSessionId: "cs_1",
        paymentIntentId: "pi_cs",
        expectedAccountId: "acct_1",
      });
    });
  });

  it("an unhandled event type is a no-op 200, not an error", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.payment_failed",
      data: { object: { id: "in_123" } },
    });
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
    expect(markOrderVoidedByInvoiceId).not.toHaveBeenCalled();
  });

  it("a malformed event object for the type is silently skipped rather than throwing", async () => {
    const response = await post({
      id: "evt_1",
      type: "invoice.paid",
      data: { object: { amount_paid: "not-a-number-and-no-id" } },
    });
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
  });
});
