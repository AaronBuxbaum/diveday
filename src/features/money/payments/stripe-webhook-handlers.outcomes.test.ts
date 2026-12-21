import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/db/client";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaymentFailedBySessionId,
} from "@/db/money/checkouts";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { disconnectShopStripeAccount } from "@/db/money/stripe-accounts";
import { hasNewerAccountUpdate } from "@/features/platform/webhook-events";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { fromStripeAmount } from "@/lib/money/payments/stripe-amounts";
import { anOrder } from "@/test/diver-money";
import { aBookingCheckout, aShopStripeAccount } from "@/test/stripe-money";
import { applyPayoutEvent } from "./payout-event";
import {
  applyAccountUpdate,
  applyDisputeEvent,
  recordSessionCustomer,
  recordSessionPaymentIntent,
  settleCheckoutPaid,
} from "./stripe-events";
import {
  type HandledStripeEventType,
  stripeWebhookHandlerFor,
  stripeWebhookHandlers,
} from "./stripe-webhook-handlers";
import type { StripeWebhookEvent } from "./webhook";

vi.mock("@/db/money/checkouts", () => ({
  markCheckoutExpiredBySessionId: vi.fn(),
  markCheckoutPaymentFailedBySessionId: vi.fn(),
}));
vi.mock("@/db/money/refunds", () => ({ recordStripeChargeRefund: vi.fn() }));
vi.mock("@/db/money/stripe-accounts", () => ({ disconnectShopStripeAccount: vi.fn() }));
vi.mock("@/features/platform/webhook-events", () => ({ hasNewerAccountUpdate: vi.fn() }));
vi.mock("@/features/shop-setup/integrations", () => ({
  dispatchIntegrationsAfterResponse: vi.fn(),
}));
vi.mock("./payout-event", () => ({ applyPayoutEvent: vi.fn() }));
vi.mock("./stripe-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./stripe-events")>()),
  applyAccountUpdate: vi.fn(),
  applyDisputeEvent: vi.fn(),
  recordSessionCustomer: vi.fn(),
  recordSessionPaymentIntent: vi.fn(),
  settleCheckoutPaid: vi.fn(),
}));

const DB = {} as DbExecutor;
const OCCURRED_AT = new Date("2026-09-01T12:00:00Z");
const SOURCE_LOOKUP: PaymentSourceLookup = {
  findSource: async () => {
    throw new Error("no handler under test asks Stripe about a payment source");
  },
};

async function deliver(
  type: HandledStripeEventType,
  object: Record<string, unknown>,
  account: string | null = "acct_1",
) {
  const outcomes: unknown[][] = [];
  const event: StripeWebhookEvent = {
    id: "evt_1",
    type,
    ...(account === null ? {} : { account }),
    data: { object },
  };
  const handled = await stripeWebhookHandlers[type]({
    db: DB,
    event,
    occurredAt: OCCURRED_AT,
    expectedLivemode: false,
    sourceLookup: SOURCE_LOOKUP,
    logOutcome: (...call) => outcomes.push(call),
  });
  return { handled, outcomes };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("finding the handler for an event type", () => {
  it("answers only for a type the table names, never for a key every object inherits", () => {
    expect(stripeWebhookHandlerFor("charge.refunded")).toBe(
      stripeWebhookHandlers["charge.refunded"],
    );
    expect(stripeWebhookHandlerFor("invoice.payment_failed")).toBeNull();
    expect(stripeWebhookHandlerFor("toString")).toBeNull();
  });
});

describe("a payload that is not the object its event type promises", () => {
  it.each([
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
    "account.updated",
    "charge.refunded",
  ] as const)("%s is logged as malformed, handled, and writes nothing", async (type) => {
    expect(await deliver(type, {})).toEqual({
      handled: "handled",
      outcomes: [["malformed_payload"]],
    });
    expect(recordSessionCustomer).not.toHaveBeenCalled();
    expect(applyAccountUpdate).not.toHaveBeenCalled();
    expect(recordStripeChargeRefund).not.toHaveBeenCalled();
  });
});

describe("checkout sessions", () => {
  it("a completed session that has not settled is logged and settles nothing", async () => {
    const delivery = await deliver("checkout.session.completed", {
      id: "cs_1",
      status: "complete",
      payment_status: "unpaid",
      amount_total: 5000,
    });
    expect(delivery).toEqual({ handled: "handled", outcomes: [["payment_not_settled"]] });
    expect(recordSessionCustomer).toHaveBeenCalledTimes(1);
    expect(settleCheckoutPaid).not.toHaveBeenCalled();
  });

  it("a late success records the payment and settles the fare", async () => {
    vi.mocked(settleCheckoutPaid).mockResolvedValue(
      aBookingCheckout({ purpose: "fare", status: "completed" }),
    );
    const session = { id: "cs_1", payment_status: "paid" };
    const { outcomes } = await deliver("checkout.session.async_payment_succeeded", session);
    expect(outcomes).toEqual([["checkout_paid"]]);
    expect(recordSessionCustomer).toHaveBeenCalledTimes(1);
    expect(recordSessionPaymentIntent).toHaveBeenCalledWith(
      DB,
      expect.objectContaining(session),
      "acct_1",
      expect.any(Function),
    );
  });

  it.each([
    ["checkout.session.async_payment_failed", null, "session_not_found"],
    ["checkout.session.async_payment_failed", "tip", "tip_expired"],
    ["checkout.session.async_payment_failed", "fare", "checkout_payment_failed"],
    ["checkout.session.expired", null, "session_not_found"],
    ["checkout.session.expired", "tip", "tip_expired"],
    ["checkout.session.expired", "fare", "checkout_expired"],
  ] as const)("%s closing %o is logged as %s", async (type, purpose, outcome) => {
    const checkout = purpose && aBookingCheckout({ purpose, status: "expired" });
    vi.mocked(markCheckoutPaymentFailedBySessionId).mockResolvedValue(checkout);
    vi.mocked(markCheckoutExpiredBySessionId).mockResolvedValue(checkout);
    expect((await deliver(type, { id: "cs_1" })).outcomes).toEqual([[outcome]]);
    expect(recordSessionCustomer).toHaveBeenCalledTimes(1);
  });
});

describe("connected accounts", () => {
  const account = {
    id: "acct_1",
    charges_enabled: true,
    payouts_enabled: true,
    details_submitted: true,
  };

  it("an update older than one already applied is logged as stale and changes nothing", async () => {
    vi.mocked(hasNewerAccountUpdate).mockResolvedValue(true);
    expect(await deliver("account.updated", account)).toEqual({
      handled: "handled",
      outcomes: [["stale_account_update", { account: "acct_1" }]],
    });
    expect(applyAccountUpdate).not.toHaveBeenCalled();
  });

  it("the newest update is applied and logged with whether it restricted the shop", async () => {
    vi.mocked(hasNewerAccountUpdate).mockResolvedValue(false);
    vi.mocked(applyAccountUpdate).mockResolvedValue(true);
    expect((await deliver("account.updated", account)).outcomes).toEqual([
      ["account_updated", { account: "acct_1", restricted: true }],
    ]);
  });

  it("a deauthorization that names no account is logged and disconnects nothing", async () => {
    expect(await deliver("account.application.deauthorized", {}, null)).toEqual({
      handled: "handled",
      outcomes: [["missing_account"]],
    });
    expect(disconnectShopStripeAccount).not.toHaveBeenCalled();
  });

  it.each([
    [{ disconnectedAt: null }, "stale_account_deauthorization"],
    [{ disconnectedAt: OCCURRED_AT }, "account_disconnected"],
    [null, "account_disconnected"],
  ])("a deauthorization that leaves the account as %o is logged as %s", async (after, outcome) => {
    vi.mocked(disconnectShopStripeAccount).mockResolvedValue(after && aShopStripeAccount(after));
    expect((await deliver("account.application.deauthorized", {})).outcomes).toEqual([[outcome]]);
  });
});

describe("a refunded charge", () => {
  const charge = { id: "ch_1", amount_refunded: 500, currency: "usd", payment_intent: "pi_1" };

  it("that names no account is logged and records nothing", async () => {
    expect(await deliver("charge.refunded", charge, null)).toEqual({
      handled: "handled",
      outcomes: [["missing_account"]],
    });
    expect(recordStripeChargeRefund).not.toHaveBeenCalled();
  });

  it("with no payment behind it is logged as having no target", async () => {
    const orphan = { ...charge, payment_intent: null };
    expect(await deliver("charge.refunded", orphan)).toEqual({
      handled: "handled",
      outcomes: [["refund_target_not_found"]],
    });
    expect(recordStripeChargeRefund).not.toHaveBeenCalled();
  });

  it("held behind a claim in flight is deferred, with nothing logged or sent on", async () => {
    vi.mocked(recordStripeChargeRefund).mockResolvedValue({ status: "deferred" });
    expect(await deliver("charge.refunded", charge)).toEqual({ handled: "deferred", outcomes: [] });
    expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
  });

  it.each([
    ["order_refunded", 1],
    ["checkout_refunded", 0],
  ] as const)("recorded as %s drains the outbox %i time(s)", async (status, drains) => {
    vi.mocked(recordStripeChargeRefund).mockResolvedValue(
      status === "order_refunded" ? { status, order: anOrder({ status: "refunded" }) } : { status },
    );
    expect(await deliver("charge.refunded", charge)).toEqual({
      handled: "handled",
      outcomes: [[`refund_${status}`]],
    });
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(drains);
  });

  it.each([
    ["idr", fromStripeAmount(500, "idr")],
    [null, 500],
  ])("in %s records the amount in the app's own cents: %i", async (currency, cents) => {
    expect(fromStripeAmount(500, "idr")).not.toBe(500);
    vi.mocked(recordStripeChargeRefund).mockResolvedValue({ status: "not_found" });
    const { outcomes } = await deliver("charge.refunded", { ...charge, currency });
    expect(outcomes).toEqual([["refund_target_not_found"]]);
    expect(recordStripeChargeRefund).toHaveBeenCalledWith(
      DB,
      expect.objectContaining({ amountRefundedCents: cents }),
      expect.anything(),
    );
  });
});

describe("disputes and payouts", () => {
  it("log whatever applying the event answered", async () => {
    vi.mocked(applyDisputeEvent).mockResolvedValue("dispute_recorded");
    vi.mocked(applyPayoutEvent).mockResolvedValue("payout_recorded");
    expect((await deliver("charge.dispute.created", {})).outcomes).toEqual([["dispute_recorded"]]);
    expect((await deliver("payout.paid", {})).outcomes).toEqual([["payout_recorded"]]);
  });
});
