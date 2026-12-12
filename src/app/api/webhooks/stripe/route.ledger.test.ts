import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("POST /api/webhooks/stripe — event ledger", () => {
  function post(event: Record<string, unknown>) {
    const payload = eventPayload(event);
    const header = signedHeader(payload, Math.floor(nowMs() / 1000));
    return POST(webhookRequest(payload, header));
  }

  it("claims every verified event before dispatching to a handler", async () => {
    const response = await post({
      id: "evt_claim_1",
      type: "invoice.paid",
      account: "acct_123",
      created: 1_700_000_000,
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    expect(response.status).toBe(200);
    expect(claimStripeWebhookEvent).toHaveBeenCalledWith(FAKE_DB, {
      id: "evt_claim_1",
      type: "invoice.paid",
      account: "acct_123",
      occurredAt: new Date(1_700_000_000 * 1000),
    });
    expect(applyInvoicePaid).toHaveBeenCalled();
  });

  // The ledger's whole job: a redelivered event (Stripe is at-least-once)
  // must not reach any handler a second time, no matter what the handler's
  // own state has since become — e.g. mark a checkout paid, then a human
  // refunds it; the same event delivered again must not re-run the paid
  // cascade and undo the refund.
  it("a second delivery of the same event id performs no handler dispatch", async () => {
    vi.mocked(claimStripeWebhookEvent).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const event = {
      id: "evt_replay_1",
      type: "checkout.session.completed",
      data: { object: { id: "cs_123", payment_status: "paid" } },
    };

    const first = await post(event);
    expect(first.status).toBe(200);
    expect(markCheckoutPaidBySessionId).toHaveBeenCalledTimes(1);

    const replayed = await post(event);
    expect(replayed.status).toBe(200);
    // Still just the one call from the first delivery — the replay never
    // reached the handler at all.
    expect(markCheckoutPaidBySessionId).toHaveBeenCalledTimes(1);
    // …and nothing released the claim, because nothing failed. A successful
    // handle keeps its claim forever (PAY-M1).
    expect(releaseStripeWebhookEventClaim).not.toHaveBeenCalled();
  });

  it("falls back to the local clock when a fixture event has no created timestamp", async () => {
    const response = await post({
      id: "evt_no_created",
      type: "invoice.paid",
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    expect(response.status).toBe(200);
    expect(claimStripeWebhookEvent).toHaveBeenCalledWith(
      FAKE_DB,
      expect.objectContaining({ id: "evt_no_created", occurredAt: expect.any(Date) }),
    );
  });

  it("refuses a stale account.updated once the ledger says a newer one already landed", async () => {
    vi.mocked(hasNewerAccountUpdate).mockResolvedValue(true);
    const response = await post({
      id: "evt_stale",
      type: "account.updated",
      created: 1_700_000_000,
      data: {
        object: {
          id: "acct_123",
          charges_enabled: false,
          payouts_enabled: false,
          details_submitted: false,
        },
      },
    });
    expect(response.status).toBe(200);
    expect(hasNewerAccountUpdate).toHaveBeenCalledWith(
      FAKE_DB,
      "acct_123",
      "evt_stale",
      new Date(1_700_000_000 * 1000),
    );
    expect(applyStripeAccountStatus).not.toHaveBeenCalled();
  });

  it("applies an account.updated when the ledger has nothing newer for that account", async () => {
    vi.mocked(hasNewerAccountUpdate).mockResolvedValue(false);
    const response = await post({
      id: "evt_fresh",
      type: "account.updated",
      created: 1_700_000_100,
      data: {
        object: {
          id: "acct_123",
          charges_enabled: true,
          payouts_enabled: true,
          details_submitted: true,
        },
      },
    });
    expect(response.status).toBe(200);
    expect(applyStripeAccountStatus).toHaveBeenCalledWith(FAKE_DB, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
  });

  /**
   * **The staleness defense only works if writer and reader agree on the key**
   * (security review finding).
   *
   * `hasNewerAccountUpdate` filters `stripe_webhook_events.account` against the
   * id it is *given* — and every caller gives it `event.data.object.id`. The
   * claim, meanwhile, stored `event.account ?? null`. For an ordinary Connect
   * delivery those are the same string and nothing shows. Should Stripe ever
   * deliver an `account.updated` without a top-level `account`, every such row
   * would land as `null`, the query would match nothing, and the whole ordering
   * check would degrade — silently — to the last-write-wins on `charges_enabled`
   * that a previous security pass closed. No existing test caught it: they all
   * omit the top-level field and only assert what the *handler* did with the
   * body.
   */
  describe("the account.updated ledger key", () => {
    const bodyOnlyEvent = {
      id: "evt_no_top_level_account",
      type: "account.updated",
      created: 1_700_000_200,
      data: {
        object: {
          id: "acct_from_body",
          charges_enabled: true,
          payouts_enabled: true,
          details_submitted: true,
        },
      },
    };

    it("claims under the id the staleness query reads back, with no top-level account", async () => {
      const response = await post(bodyOnlyEvent);
      expect(response.status).toBe(200);
      expect(claimStripeWebhookEvent).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ id: "evt_no_top_level_account", account: "acct_from_body" }),
      );
      // Same id on both sides — that agreement *is* the defense.
      expect(hasNewerAccountUpdate).toHaveBeenCalledWith(
        FAKE_DB,
        "acct_from_body",
        "evt_no_top_level_account",
        new Date(1_700_000_200 * 1000),
      );
    });

    it("still prefers the top-level account when Stripe sends one", async () => {
      const response = await post({
        ...bodyOnlyEvent,
        id: "evt_top_level_account",
        account: "acct_top_level",
      });
      expect(response.status).toBe(200);
      expect(claimStripeWebhookEvent).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ account: "acct_top_level" }),
      );
    });

    it("leaves a non-account event's ledger key alone", async () => {
      const response = await post({
        id: "evt_invoice_no_account",
        type: "invoice.paid",
        data: { object: { id: "in_123", amount_paid: 4500 } },
      });
      expect(response.status).toBe(200);
      expect(claimStripeWebhookEvent).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ account: null }),
      );
    });

    /** A malformed body has no id to fall back to; the claim must still happen. */
    it("claims a malformed account.updated rather than throwing", async () => {
      const response = await post({
        id: "evt_malformed_account",
        type: "account.updated",
        data: { object: { charges_enabled: true } },
      });
      expect(response.status).toBe(200);
      expect(claimStripeWebhookEvent).toHaveBeenCalledWith(
        FAKE_DB,
        expect.objectContaining({ account: null }),
      );
      expect(applyStripeAccountStatus).not.toHaveBeenCalled();
    });
  });
});

describe("POST /api/webhooks/stripe — structured logging", () => {
  function post(event: Record<string, unknown>) {
    const payload = eventPayload(event);
    const header = signedHeader(payload, Math.floor(nowMs() / 1000));
    return POST(webhookRequest(payload, header));
  }

  function loggedLines(calls: unknown[][]) {
    return calls.map((call) => JSON.parse(call[0] as string));
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.mocked(console.log).mockRestore();
    vi.mocked(console.warn).mockRestore();
    vi.mocked(console.error).mockRestore();
  });

  it("logs the event id/type/account and the handler's outcome for a handled event", async () => {
    await post({
      id: "evt_log_1",
      type: "invoice.paid",
      account: "acct_123",
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });

    const lines = loggedLines(vi.mocked(console.log).mock.calls);
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.event_received",
        eventId: "evt_log_1",
        eventType: "invoice.paid",
        account: "acct_123",
      }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.handler_outcome",
        eventId: "evt_log_1",
        outcome: "order_not_found",
      }),
    );
  });

  it("logs a null/refused handler outcome rather than vanishing silently", async () => {
    vi.mocked(markCheckoutPaidBySessionId).mockResolvedValue(null);
    await post({
      id: "evt_log_2",
      type: "checkout.session.completed",
      data: { object: { id: "cs_unknown", payment_status: "paid" } },
    });

    const lines = loggedLines(vi.mocked(console.log).mock.calls);
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.handler_outcome",
        eventId: "evt_log_2",
        outcome: "session_not_found",
      }),
    );
  });

  it("logs a duplicate-event outcome without dispatching to a handler", async () => {
    vi.mocked(claimStripeWebhookEvent).mockResolvedValue(false);
    await post({
      id: "evt_log_dup",
      type: "invoice.paid",
      data: { object: { id: "in_123" } },
    });

    const lines = loggedLines(vi.mocked(console.log).mock.calls);
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.handler_outcome",
        eventId: "evt_log_dup",
        outcome: "duplicate_event",
      }),
    );
  });

  // Issue #2239: a thrown error's own text can carry a customer email or a
  // request body fragment, so the log names its class and never its message.
  it.each([
    ["customer_record_failed", () => vi.mocked(recordCheckoutStripeCustomer)],
    ["payment_intent_record_failed", () => vi.mocked(recordCheckoutPaymentIntent)],
  ])("logs %s by error class, never the thrown message", async (outcome, recorder) => {
    recorder().mockRejectedValue(new TypeError("duplicate key for nora@example.com"));
    await post({
      id: "evt_log_err",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_123",
          payment_status: "paid",
          customer: "cus_diver",
          payment_intent: "pi_1",
        },
      },
    });

    const lines = loggedLines(vi.mocked(console.log).mock.calls);
    expect(lines).toContainEqual(
      expect.objectContaining({ eventId: "evt_log_err", outcome, errorCode: "TypeError" }),
    );
    const written = JSON.stringify(lines);
    expect(written).not.toContain("nora@example.com");
    expect(written).not.toContain("duplicate key");
  });
});
