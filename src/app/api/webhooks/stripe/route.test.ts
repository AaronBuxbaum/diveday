import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetForTests as forgetWebhookRefusalReports } from "@/features/platform/webhook-refusal";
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
const { applyStripeAccountStatus, disconnectShopStripeAccount, stripeAccountHolder } = await import(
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

describe("POST /api/webhooks/stripe — fails closed on a bad signature", () => {
  it("returns 503 when no webhook secret is configured", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
    const payload = eventPayload({ id: "evt_1", type: "invoice.paid", data: { object: {} } });
    const response = await POST(
      webhookRequest(payload, signedHeader(payload, Math.floor(nowMs() / 1000))),
    );
    expect(response.status).toBe(503);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
  });

  it("logs a bad signature as webhook.refused before answering 400", async () => {
    forgetWebhookRefusalReports();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const payload = eventPayload({ id: "evt_1", type: "invoice.paid", data: { object: {} } });
    const badHeader = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_wrong");
    const response = await POST(webhookRequest(payload, badHeader));
    const lines = warn.mock.calls.map((call) => JSON.parse(String(call[0])));
    warn.mockRestore();
    expect(response.status).toBe(400);
    expect(lines).toContainEqual(
      expect.objectContaining({ event: "webhook.refused", webhook: "stripe" }),
    );
  });

  it("returns 400 with a missing signature header", async () => {
    const payload = eventPayload({ id: "evt_1", type: "invoice.paid", data: { object: {} } });
    const response = await POST(webhookRequest(payload, null));
    expect(response.status).toBe(400);
  });

  it("returns 400 with a signature that doesn't match the payload", async () => {
    const payload = eventPayload({ id: "evt_1", type: "invoice.paid", data: { object: {} } });
    const badHeader = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_wrong");
    const response = await POST(webhookRequest(payload, badHeader));
    expect(response.status).toBe(400);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
  });

  it("never reaches event handling before signature verification, no matter the event type", async () => {
    const payload = eventPayload({
      id: "evt_1",
      type: "account.application.deauthorized",
      account: "acct_evil",
      data: { object: {} },
    });
    const response = await POST(webhookRequest(payload, "t=1,v1=deadbeef"));
    expect(response.status).toBe(400);
    expect(disconnectShopStripeAccount).not.toHaveBeenCalled();
  });

  it("verifies and accepts requests signed by the test webhook secret when configured", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "whsec_test_mode");
    const payload = eventPayload({
      id: "evt_1",
      type: "invoice.paid",
      livemode: false,
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_test_mode");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).toHaveBeenCalledWith(FAKE_DB, {
      stripeInvoiceId: "in_123",
      amountPaidCents: 4500,
      expectedAccountId: undefined,
      taxCents: null,
    });
  });

  // With a live secret configured the deployment takes real money, so a
  // test-signed event verifies and is then ignored unless it is the canonical
  // demo's (ADR 20261009-demo-test-mode-payments; "test-mode events on a live
  // platform" below).
  it("tries test webhook secret if live webhook secret fails, and verifies when the test secret matches", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_live_mode");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "whsec_test_mode");
    const payload = eventPayload({
      id: "evt_1",
      type: "invoice.paid",
      livemode: false,
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_test_mode");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(200);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
  });

  it("ignores (200, no state change) a checkout.session.completed signed by the live secret but claiming livemode:false", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_live_mode");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
    const payload = eventPayload({
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: false,
      data: { object: { id: "cs_123", payment_status: "paid" } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_live_mode");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(claimStripeWebhookEvent).not.toHaveBeenCalled();
  });

  it("ignores (200, no state change) a checkout.session.completed signed by the test secret but claiming livemode:true", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "whsec_test_mode");
    const payload = eventPayload({
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: true,
      data: { object: { id: "cs_123", payment_status: "paid" } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_test_mode");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(claimStripeWebhookEvent).not.toHaveBeenCalled();
  });

  it("ignores (200, no state change) an event with livemode omitted entirely", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_live_mode");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "");
    const payload = JSON.stringify({
      id: "evt_1",
      type: "checkout.session.completed",
      data: { object: { id: "cs_123", payment_status: "paid" } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_live_mode");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(claimStripeWebhookEvent).not.toHaveBeenCalled();
  });

  it("fails with 400 when both are configured but signature matches neither", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_live_mode");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "whsec_test_mode");
    const payload = eventPayload({
      id: "evt_1",
      type: "invoice.paid",
      data: { object: { id: "in_123", amount_paid: 4500 } },
    });
    const header = signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_wrong");
    const response = await POST(webhookRequest(payload, header));
    expect(response.status).toBe(400);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
  });
});

// PAY-M1: the claim is committed independently of the handler, so before this
// a throw anywhere in the dispatch left the row behind. Stripe redelivered, the
// claim said "already seen", the route answered 200, and Stripe marked the
// event delivered having never handled it — for invoice.paid, invoice.voided
// and account.application.deauthorized there is no other self-heal, so the
// order simply never went paid. Every arm below therefore has to give the claim
// back and answer non-2xx so Stripe actually retries.
describe("POST /api/webhooks/stripe — a failed handle releases its claim", () => {
  function post(event: Record<string, unknown>) {
    const payload = eventPayload(event);
    const header = signedHeader(payload, Math.floor(nowMs() / 1000));
    return POST(webhookRequest(payload, header));
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.mocked(console.log).mockRestore();
    vi.mocked(console.error).mockRestore();
  });

  const boom = new Error("db is down");

  /** Every dispatch arm, with the db call that can throw inside it. */
  const arms: Array<{
    name: string;
    event: Record<string, unknown>;
    arrange: () => void;
  }> = [
    {
      name: "invoice.paid",
      event: { id: "evt_fail_paid", type: "invoice.paid", data: { object: { id: "in_1" } } },
      arrange: () => vi.mocked(applyInvoicePaid).mockRejectedValue(boom),
    },
    {
      name: "invoice.voided",
      event: {
        id: "evt_fail_void",
        type: "invoice.voided",
        account: "acct_1",
        data: { object: { id: "in_1" } },
      },
      arrange: () => vi.mocked(markOrderVoidedByInvoiceId).mockRejectedValue(boom),
    },
    {
      name: "checkout.session.completed",
      event: {
        id: "evt_fail_checkout",
        type: "checkout.session.completed",
        data: { object: { id: "cs_1", payment_status: "paid" } },
      },
      arrange: () => vi.mocked(markCheckoutPaidBySessionId).mockRejectedValue(boom),
    },
    {
      name: "checkout.session.async_payment_succeeded",
      event: {
        id: "evt_fail_async",
        type: "checkout.session.async_payment_succeeded",
        data: { object: { id: "cs_1" } },
      },
      arrange: () => vi.mocked(markCheckoutPaidBySessionId).mockRejectedValue(boom),
    },
    {
      name: "checkout.session.async_payment_failed",
      event: {
        id: "evt_fail_async_failed",
        type: "checkout.session.async_payment_failed",
        data: { object: { id: "cs_1" } },
      },
      arrange: () => vi.mocked(markCheckoutPaymentFailedBySessionId).mockRejectedValue(boom),
    },
    {
      name: "checkout.session.expired",
      event: {
        id: "evt_fail_expired",
        type: "checkout.session.expired",
        data: { object: { id: "cs_1" } },
      },
      arrange: () => vi.mocked(markCheckoutExpiredBySessionId).mockRejectedValue(boom),
    },
    {
      name: "account.updated (staleness check)",
      event: {
        id: "evt_fail_stale",
        type: "account.updated",
        data: {
          object: {
            id: "acct_1",
            charges_enabled: true,
            payouts_enabled: true,
            details_submitted: true,
          },
        },
      },
      arrange: () => vi.mocked(hasNewerAccountUpdate).mockRejectedValue(boom),
    },
    {
      name: "account.updated (status write)",
      event: {
        id: "evt_fail_account",
        type: "account.updated",
        data: {
          object: {
            id: "acct_1",
            charges_enabled: true,
            payouts_enabled: true,
            details_submitted: true,
          },
        },
      },
      arrange: () => vi.mocked(applyStripeAccountStatus).mockRejectedValue(boom),
    },
    {
      name: "account.application.deauthorized",
      event: {
        id: "evt_fail_deauth",
        type: "account.application.deauthorized",
        account: "acct_1",
        data: { object: {} },
      },
      arrange: () => vi.mocked(disconnectShopStripeAccount).mockRejectedValue(boom),
    },
    {
      name: "charge.refunded",
      event: {
        id: "evt_fail_refund",
        type: "charge.refunded",
        account: "acct_1",
        data: { object: { id: "ch_1", amount_refunded: 500, payment_intent: "pi_1" } },
      },
      arrange: () => vi.mocked(recordStripeChargeRefund).mockRejectedValue(boom),
    },
    {
      name: "charge.dispute.created",
      event: {
        id: "evt_fail_dispute",
        type: "charge.dispute.created",
        account: "acct_1",
        data: {
          object: {
            id: "dp_1",
            amount: 500,
            currency: "usd",
            created: 1_800_000_000,
            status: "needs_response",
            payment_intent: "pi_1",
          },
        },
      },
      arrange: () => vi.mocked(recordStripeDispute).mockRejectedValue(boom),
    },
    {
      name: "payout.paid",
      event: {
        id: "evt_fail_payout",
        type: "payout.paid",
        account: "acct_1",
        data: {
          object: {
            id: "po_1",
            amount: 500,
            currency: "usd",
            arrival_date: 1_800_000_000,
            status: "paid",
          },
        },
      },
      arrange: () => vi.mocked(recordStripePayout).mockRejectedValue(boom),
    },
  ];

  for (const arm of arms) {
    it(`${arm.name} answers 5xx and releases the claim when its handler throws`, async () => {
      arm.arrange();
      const response = await post(arm.event);

      // Non-2xx, or Stripe treats this delivery as done and never retries.
      expect(response.status).toBe(500);
      expect(releaseStripeWebhookEventClaim).toHaveBeenCalledWith(FAKE_DB, arm.event.id);
      // Reported to Sentry with its real message and stack.
      expect(Sentry.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: expect.objectContaining({ stripe_webhook_stage: "handler" }),
        }),
      );
    });
  }

  it("sends Sentry the handler's real error, message and all, tagged with the event", async () => {
    const failure = new TypeError('duplicate key: (email)=(nora@example.com) for "Nora Diaz"');
    vi.mocked(applyInvoicePaid).mockRejectedValue(failure);

    const response = await post({
      id: "evt_leaky",
      type: "invoice.paid",
      data: { object: { id: "in_1" } },
    });

    expect(response.status).toBe(500);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(failure, {
      tags: {
        stripe_event_id: "evt_leaky",
        stripe_webhook_event_type: "invoice.paid",
        stripe_webhook_stage: "handler",
      },
    });
  });

  // A database error wraps the driver's own: its class and SQLSTATE say what
  // went wrong without the bound parameters the outer message quotes.
  it("tags the Sentry report by stage and logs the class and driver code, never a message", async () => {
    const cause = Object.assign(new Error("Key (email)=(nora@example.com) already exists"), {
      name: "PostgresError",
      code: "23505",
    });
    vi.mocked(applyInvoicePaid).mockRejectedValue(
      new Error("Failed query: update orders params: nora@example.com", { cause }),
    );
    const releaseCause = Object.assign(new Error("terminating connection"), { code: "57P01" });
    vi.mocked(releaseStripeWebhookEventClaim).mockRejectedValue(
      new Error("Failed query: update stripe_webhook_events", { cause: releaseCause }),
    );

    expect(
      (await post({ id: "evt_sql", type: "invoice.paid", data: { object: { id: "in_1" } } }))
        .status,
    ).toBe(500);

    const tags = vi
      .mocked(Sentry.captureException)
      .mock.calls.map(([, context]) => (context as { tags: Record<string, string> }).tags);
    expect(tags).toContainEqual({
      stripe_event_id: "evt_sql",
      stripe_webhook_event_type: "invoice.paid",
      stripe_webhook_stage: "handler",
    });
    expect(tags).toContainEqual(expect.objectContaining({ stripe_webhook_stage: "claim_release" }));

    const lines = [
      ...vi.mocked(console.log).mock.calls,
      ...vi.mocked(console.error).mock.calls,
    ].map((call) => JSON.parse(call[0] as string));
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.handler_outcome",
        outcome: "handler_failed",
        errorCode: "Error",
        causeName: "PostgresError",
        causeCode: "23505",
      }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "stripe_webhook.claim_release_failed",
        errorCode: "Error",
        causeCode: "57P01",
      }),
    );
    const written = JSON.stringify(lines);
    expect(written).not.toContain("nora@example.com");
  });

  it("a release that itself fails never masks the original error", async () => {
    const releaseBoom = new Error("release failed too");
    vi.mocked(applyInvoicePaid).mockRejectedValue(boom);
    vi.mocked(releaseStripeWebhookEventClaim).mockRejectedValue(releaseBoom);

    const response = await post({
      id: "evt_release_boom",
      type: "invoice.paid",
      data: { object: { id: "in_1" } },
    });

    // Still a retry-triggering 5xx, and both failures are reported — the
    // handler's own error above all, since a swallowed release error would
    // otherwise be the only thing anyone saw.
    expect(response.status).toBe(500);
    const stages = vi
      .mocked(Sentry.captureException)
      .mock.calls.map(
        ([, context]) => (context as { tags: Record<string, string> }).tags.stripe_webhook_stage,
      );
    expect(stages).toEqual(expect.arrayContaining(["handler", "claim_release"]));
    const sent = vi.mocked(Sentry.captureException).mock.calls.map(([error]) => error);
    expect(sent).toEqual(expect.arrayContaining([boom, releaseBoom]));
  });

  it("never releases a claim it never took (a duplicate is not a failure)", async () => {
    vi.mocked(claimStripeWebhookEvent).mockResolvedValue(false);
    vi.mocked(applyInvoicePaid).mockRejectedValue(boom);

    const response = await post({
      id: "evt_dup_no_release",
      type: "invoice.paid",
      data: { object: { id: "in_1" } },
    });

    expect(response.status).toBe(200);
    expect(applyInvoicePaid).not.toHaveBeenCalled();
    expect(releaseStripeWebhookEventClaim).not.toHaveBeenCalled();
  });
});

/**
 * A live deployment configures a test-mode webhook secret only so the demo
 * shop's test-mode checkout can confirm (ADR 20261009-demo-test-mode-payments).
 * Correctly signed test events about any other account must change nothing,
 * so that secret can never move a real shop's money.
 */
describe("POST /api/webhooks/stripe — test-mode events on a live platform", () => {
  const DEMO_ACCOUNT = "acct_demoTestMode1";

  function testModeCheckout(account: string | undefined) {
    const payload = eventPayload({
      id: "evt_test_1",
      type: "checkout.session.completed",
      livemode: false,
      ...(account ? { account } : {}),
      data: { object: { id: "cs_test_123", payment_status: "paid" } },
    });
    return POST(
      webhookRequest(payload, signedHeader(payload, Math.floor(nowMs() / 1000), "whsec_test_mode")),
    );
  }

  beforeEach(() => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("STRIPE_TEST_WEBHOOK_SECRET", "whsec_test_mode");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_platform123");
    vi.stubEnv("STRIPE_DEMO_ACCOUNT_ID", DEMO_ACCOUNT);
    vi.stubEnv("STRIPE_DEMO_SECRET_KEY", "sk_test_demoKey1234");
    vi.stubEnv("VERCEL_ENV", "");
    vi.mocked(stripeAccountHolder)
      .mockReset()
      .mockResolvedValue({ isDemo: true, isCanonicalDemo: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("acts on the demo account's test checkout", async () => {
    const response = await testModeCheckout(DEMO_ACCOUNT);
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).toHaveBeenCalled();
  });

  it("ignores a test event about any other account, or about none", async () => {
    for (const account of ["acct_realShop123", undefined]) {
      const response = await testModeCheckout(account);
      expect(response.status).toBe(200);
    }
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(claimStripeWebhookEvent).not.toHaveBeenCalled();
  });

  it("ignores the demo account's test event while anyone but the canonical demo holds it", async () => {
    for (const holder of [
      null,
      { isDemo: false, isCanonicalDemo: false },
      { isDemo: true, isCanonicalDemo: false },
    ]) {
      vi.mocked(stripeAccountHolder).mockResolvedValueOnce(holder);
      await testModeCheckout(DEMO_ACCOUNT);
    }
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
    expect(claimStripeWebhookEvent).not.toHaveBeenCalled();
  });

  it("counts a live webhook secret, or Vercel production, as real money whatever the key says", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_platform123");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_live_mode");
    await testModeCheckout("acct_realShop123");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("VERCEL_ENV", "production");
    await testModeCheckout("acct_realShop123");
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
  });

  it("ignores every test event when the demo pair is not configured", async () => {
    vi.stubEnv("STRIPE_DEMO_SECRET_KEY", "");
    const response = await testModeCheckout(DEMO_ACCOUNT);
    expect(response.status).toBe(200);
    expect(markCheckoutPaidBySessionId).not.toHaveBeenCalled();
  });

  it("leaves a test-mode deployment alone: no live key or secret, no restriction", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_platform123");
    await testModeCheckout("acct_anyShop123");
    expect(markCheckoutPaidBySessionId).toHaveBeenCalled();
  });
});
