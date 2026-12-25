import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookingCheckout } from "@/db/schema";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { anOrder } from "@/test/diver-money";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { aBookingCheckout, aPaymentDispute, aShopStripeAccount } from "@/test/stripe-money";
import type { StripeWebhookEvent } from "./webhook";

vi.mock("@/db/money/checkouts", () => ({
  markCheckoutPaidBySessionId: vi.fn(),
  recordCheckoutPaymentIntent: vi.fn(),
  recordCheckoutStripeCustomer: vi.fn(),
}));
vi.mock("@/db/money/orders", () => ({
  applyInvoicePaid: vi.fn(),
  markOrderVoidedByInvoiceId: vi.fn(),
  recordOrderPaymentIntent: vi.fn(),
}));
vi.mock("@/db/money/stripe-accounts", () => ({ applyStripeAccountStatus: vi.fn() }));
vi.mock("@/features/money/party-payment-receipt", () => ({ sendPartyPaymentReceipt: vi.fn() }));
vi.mock("@/features/money/payment-disputes", () => ({ recordStripeDispute: vi.fn() }));
vi.mock("@/features/money/refund-failures", () => ({ recordStripeRefundFailure: vi.fn() }));
vi.mock("@/features/money/stripe-restricted", () => ({ tellOwnersPaymentsRestricted: vi.fn() }));
vi.mock("@/features/shop-setup/integrations", () => ({
  dispatchIntegrationsAfterResponse: vi.fn(),
}));
// `Intl` knows no one-letter currency; the schema's own floor is what the "x" cases pin.
vi.mock("@/lib/money/payments/stripe-amounts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/money/payments/stripe-amounts")>();
  return {
    ...real,
    fromStripeAmount: (amount: number, currency: string) =>
      currency.length === 1 ? amount : real.fromStripeAmount(amount, currency),
  };
});

const checkouts = await import("@/db/money/checkouts");
const orders = await import("@/db/money/orders");
const { applyStripeAccountStatus } = await import("@/db/money/stripe-accounts");
const { sendPartyPaymentReceipt } = await import("@/features/money/party-payment-receipt");
const { recordStripeDispute } = await import("@/features/money/payment-disputes");
const { recordStripeRefundFailure } = await import("@/features/money/refund-failures");
const { tellOwnersPaymentsRestricted } = await import("@/features/money/stripe-restricted");
const { dispatchIntegrationsAfterResponse } = await import("@/features/shop-setup/integrations");
const events = await import("./stripe-events");

const db = SENTINEL_DB;
const lookup: PaymentSourceLookup = {
  findSource: async () => {
    throw new Error("no handler under test asks Stripe about a payment source");
  },
};
const OCCURRED_AT = new Date(Date.UTC(2026, 9, 3, 12));
const ORDER = anOrder({ id: "ord_1", shopId: "shop_1" });

function stripeEvent(
  type: string,
  object: Record<string, unknown>,
  account: string | null = "acct_1",
): StripeWebhookEvent {
  const event = { id: "evt_1", type, livemode: true, data: { object } };
  return account === null ? event : { ...event, account };
}

afterEach(() => vi.clearAllMocks());

describe("handleInvoicePaid", () => {
  const paidInvoice = {
    id: "in_1",
    amount_paid: 150_000_000,
    currency: "idr",
    payment_intent: "pi_1",
  };

  it("refuses an invoice without an id and settles nothing", async () => {
    const result = await events.handleInvoicePaid(db, stripeEvent("invoice.paid", { id: "" }));
    expect(result).toEqual({ outcome: "malformed_payload" });
    expect(orders.applyInvoicePaid).not.toHaveBeenCalled();
  });

  it("settles a Stripe-collected order in the shop's unit and records its PaymentIntent", async () => {
    vi.mocked(orders.applyInvoicePaid).mockResolvedValue({ status: "settled", order: ORDER });
    const result = await events.handleInvoicePaid(
      db,
      stripeEvent("invoice.paid", {
        ...paidInvoice,
        total_tax_amounts: [{ amount: 300 }, { amount: 200 }],
      }),
    );
    expect(result).toEqual({ outcome: "order_paid" });
    expect(orders.applyInvoicePaid).toHaveBeenCalledWith(db, {
      stripeInvoiceId: "in_1",
      amountPaidCents: 1_500_000,
      expectedAccountId: "acct_1",
      taxCents: 5,
      paidOutOfBand: undefined,
    });
    expect(orders.recordOrderPaymentIntent).toHaveBeenCalledWith(db, {
      stripeInvoiceId: "in_1",
      paymentIntentId: "pi_1",
      expectedAccountId: "acct_1",
    });
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });

  it("reads the newer tax list when the older one is absent, and no tax as null", async () => {
    vi.mocked(orders.applyInvoicePaid).mockResolvedValue({ status: "settled", order: ORDER });
    await events.handleInvoicePaid(
      db,
      stripeEvent("invoice.paid", { id: "in_1", currency: "usd", total_taxes: [{ amount: 40 }] }),
    );
    await events.handleInvoicePaid(
      db,
      stripeEvent("invoice.paid", { id: "in_2", currency: "usd" }),
    );
    const calls = vi.mocked(orders.applyInvoicePaid).mock.calls;
    expect(calls.map(([, input]) => [input.taxCents, input.amountPaidCents])).toEqual([
      [40, 0],
      [null, 0],
    ]);
  });

  it("logs a counter settlement by its order and records no PaymentIntent", async () => {
    vi.mocked(orders.applyInvoicePaid).mockResolvedValue({ status: "counter", order: ORDER });
    const result = await events.handleInvoicePaid(db, stripeEvent("invoice.paid", paidInvoice));
    expect(result).toEqual({
      outcome: "order_paid_at_counter",
      extra: { orderId: "ord_1", shopId: "shop_1" },
    });
    expect(orders.recordOrderPaymentIntent).not.toHaveBeenCalled();
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["deferred", "deferred"],
    ["not_found", "order_not_found"],
  ] as const)("answers %s with %s and tells nobody", async (status, outcome) => {
    vi.mocked(orders.applyInvoicePaid).mockResolvedValue({ status });
    const result = await events.handleInvoicePaid(db, stripeEvent("invoice.paid", paidInvoice));
    expect(result).toEqual({ outcome });
    expect(orders.recordOrderPaymentIntent).not.toHaveBeenCalled();
    expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
  });
});

describe("handleInvoiceVoided", () => {
  it("refuses an invoice without an id and voids nothing", async () => {
    expect(await events.handleInvoiceVoided(db, stripeEvent("invoice.voided", {}))).toBe(
      "malformed_payload",
    );
    expect(orders.markOrderVoidedByInvoiceId).not.toHaveBeenCalled();
  });

  it("refuses an event with no account and voids nothing", async () => {
    const event = stripeEvent("invoice.voided", { id: "in_1" }, null);
    expect(await events.handleInvoiceVoided(db, event)).toBe("missing_account");
    expect(orders.markOrderVoidedByInvoiceId).not.toHaveBeenCalled();
  });

  it("voids the account's order and tells the integrations", async () => {
    vi.mocked(orders.markOrderVoidedByInvoiceId).mockResolvedValue(ORDER);
    expect(
      await events.handleInvoiceVoided(db, stripeEvent("invoice.voided", { id: "in_1" })),
    ).toBe("order_voided");
    expect(orders.markOrderVoidedByInvoiceId).toHaveBeenCalledWith(db, "in_1", "acct_1");
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });

  it("answers an order it cannot find without telling anyone", async () => {
    vi.mocked(orders.markOrderVoidedByInvoiceId).mockResolvedValue(null);
    expect(
      await events.handleInvoiceVoided(db, stripeEvent("invoice.voided", { id: "in_1" })),
    ).toBe("order_not_found");
    expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
  });
});

describe("handleRefundUpdated", () => {
  const failedRefund = {
    id: "re_1",
    amount: 150_000_000,
    currency: "idr",
    status: "failed",
    failure_reason: "declined",
    payment_intent: { id: "pi_1" },
  };

  it.each([
    ["no amount", { amount: undefined }, "acct_1", "malformed_payload"],
    ["no account", {}, null, "missing_account"],
    ["no PaymentIntent", { payment_intent: null }, "acct_1", "refund_target_not_found"],
  ])("refuses a refund with %s and records nothing", async (_, change, account, outcome) => {
    const event = stripeEvent("charge.refund.updated", { ...failedRefund, ...change }, account);
    expect(await events.handleRefundUpdated(db, event, OCCURRED_AT, lookup)).toBe(outcome);
    expect(recordStripeRefundFailure).not.toHaveBeenCalled();
  });

  it.each(["p", { id: "p" }])(
    "takes one-character ids, currency and PaymentIntent %o, the floors",
    async (ref) => {
      vi.mocked(recordStripeRefundFailure).mockResolvedValue({ status: "not_failed" });
      const refund = { ...failedRefund, id: "r", currency: "x", payment_intent: ref };
      const event = stripeEvent("charge.refund.updated", refund);
      expect(await events.handleRefundUpdated(db, event, OCCURRED_AT, lookup)).toBe(
        "refund_failure_not_failed",
      );
      expect(vi.mocked(recordStripeRefundFailure).mock.calls[0]?.[1]).toMatchObject({
        paymentIntentId: "p",
        refund: { id: "r", currency: "x" },
      });
    },
  );

  it.each(["failed", "canceled"])(
    "records a %s refund Stripe gives no reason for",
    async (status) => {
      vi.mocked(recordStripeRefundFailure).mockResolvedValue({ status: "reversed" });
      const { failure_reason: _, ...unexplained } = failedRefund;
      const event = stripeEvent("charge.refund.updated", { ...unexplained, status });
      expect(await events.handleRefundUpdated(db, event, OCCURRED_AT, lookup)).toBe(
        "refund_failure_reversed",
      );
      expect(vi.mocked(recordStripeRefundFailure).mock.calls[0]?.[1].refund).toMatchObject({
        status,
        failureReason: null,
      });
    },
  );

  it("records the failure in the shop's unit and logs its outcome", async () => {
    vi.mocked(recordStripeRefundFailure).mockResolvedValue({ status: "not_found" });
    const event = stripeEvent("charge.refund.updated", failedRefund);
    expect(await events.handleRefundUpdated(db, event, OCCURRED_AT, lookup)).toBe(
      "refund_failure_not_found",
    );
    expect(recordStripeRefundFailure).toHaveBeenCalledWith(
      db,
      {
        stripeAccountId: "acct_1",
        paymentIntentId: "pi_1",
        refund: {
          id: "re_1",
          amountCents: 1_500_000,
          currency: "idr",
          status: "failed",
          failureReason: "declined",
        },
        occurredAt: OCCURRED_AT,
      },
      lookup,
    );
  });
});

describe("applyDisputeEvent", () => {
  const dispute = {
    id: "dp_1",
    amount: 150_000_000,
    currency: "idr",
    created: 1_790_000_000,
    status: "needs_response",
    reason: "fraudulent",
    payment_intent: "pi_1",
    evidence_details: { due_by: 1_791_000_000 },
  };

  it.each([
    ["no status", { status: "" }, "acct_1", "malformed_payload"],
    ["no account", {}, null, "missing_account"],
    ["no PaymentIntent", { payment_intent: undefined }, "acct_1", "dispute_target_not_found"],
  ])("refuses a dispute with %s and records nothing", async (_, change, account, outcome) => {
    const event = stripeEvent("charge.dispute.created", { ...dispute, ...change }, account);
    expect(await events.applyDisputeEvent(db, event, OCCURRED_AT, lookup)).toBe(outcome);
    expect(recordStripeDispute).not.toHaveBeenCalled();
  });

  it("records the dispute in the shop's unit with Stripe's instants", async () => {
    vi.mocked(recordStripeDispute).mockResolvedValue({
      status: "recorded",
      dispute: aPaymentDispute(),
    });
    const event = stripeEvent("charge.dispute.created", dispute);
    expect(await events.applyDisputeEvent(db, event, OCCURRED_AT, lookup)).toBe("dispute_recorded");
    expect(recordStripeDispute).toHaveBeenCalledWith(
      db,
      {
        stripeAccountId: "acct_1",
        eventType: "charge.dispute.created",
        occurredAt: OCCURRED_AT,
        dispute: {
          id: "dp_1",
          paymentIntentId: "pi_1",
          amountCents: 1_500_000,
          currency: "idr",
          reason: "fraudulent",
          status: "needs_response",
          evidenceDueBy: new Date(1_791_000_000_000),
          createdAt: new Date(1_790_000_000_000),
        },
      },
      lookup,
    );
  });

  it("records a one-letter currency, an empty reason and no deadline as Stripe sent them", async () => {
    vi.mocked(recordStripeDispute).mockResolvedValue({
      status: "recorded",
      dispute: aPaymentDispute(),
    });
    const event = stripeEvent("charge.dispute.created", {
      ...dispute,
      currency: "x",
      reason: "",
      evidence_details: null,
    });
    await events.applyDisputeEvent(db, event, OCCURRED_AT, lookup);
    expect(vi.mocked(recordStripeDispute).mock.calls[0]?.[1].dispute).toMatchObject({
      currency: "x",
      reason: "",
      evidenceDueBy: null,
    });
  });

  it.each(["p", { id: "p" }])(
    "takes one-character ids, status and PaymentIntent %o, the floors",
    async (ref) => {
      vi.mocked(recordStripeDispute).mockResolvedValue({
        status: "recorded",
        dispute: aPaymentDispute(),
      });
      const event = stripeEvent("charge.dispute.created", {
        ...dispute,
        id: "d",
        status: "s",
        payment_intent: ref,
      });
      expect(await events.applyDisputeEvent(db, event, OCCURRED_AT, lookup)).toBe(
        "dispute_recorded",
      );
      expect(vi.mocked(recordStripeDispute).mock.calls[0]?.[1].dispute).toMatchObject({
        id: "d",
        status: "s",
        paymentIntentId: "p",
      });
    },
  );

  it.each([
    ["stale", "stale_dispute_event"],
    ["not_found", "dispute_target_not_found"],
  ] as const)("answers %s with %s", async (status, outcome) => {
    vi.mocked(recordStripeDispute).mockResolvedValue({ status });
    const event = stripeEvent("charge.dispute.updated", dispute);
    expect(await events.applyDisputeEvent(db, event, OCCURRED_AT, lookup)).toBe(outcome);
  });
});

describe("recordSessionPaymentIntent and recordSessionCustomer", () => {
  const logOutcome = vi.fn();

  it("record the session's PaymentIntent and Customer, string or expanded", async () => {
    await events.recordSessionPaymentIntent(
      db,
      { id: "cs_1", payment_intent: { id: "pi_1" } },
      "acct_1",
      logOutcome,
    );
    await events.recordSessionCustomer(db, { id: "cs_1", customer: "cus_1" }, "acct_1", logOutcome);
    await events.recordSessionCustomer(
      db,
      { id: "cs_2", customer: { id: "cus_2" } },
      undefined,
      logOutcome,
    );
    expect(checkouts.recordCheckoutPaymentIntent).toHaveBeenCalledWith(db, {
      stripeSessionId: "cs_1",
      paymentIntentId: "pi_1",
      expectedAccountId: "acct_1",
    });
    expect(vi.mocked(checkouts.recordCheckoutStripeCustomer).mock.calls).toEqual([
      [db, { stripeSessionId: "cs_1", stripeCustomerId: "cus_1", expectedAccountId: "acct_1" }],
      [db, { stripeSessionId: "cs_2", stripeCustomerId: "cus_2", expectedAccountId: undefined }],
    ]);
    expect(logOutcome).not.toHaveBeenCalled();
  });

  it("write nothing for a session with neither", async () => {
    await events.recordSessionPaymentIntent(
      db,
      { id: "cs_1", payment_intent: null },
      "acct_1",
      logOutcome,
    );
    await events.recordSessionCustomer(db, { id: "cs_1", customer: null }, "acct_1", logOutcome);
    expect(checkouts.recordCheckoutPaymentIntent).not.toHaveBeenCalled();
    expect(checkouts.recordCheckoutStripeCustomer).not.toHaveBeenCalled();
  });

  it("log a failed write by its error class, or as unknown, and never throw", async () => {
    const session = { id: "cs_1", payment_intent: "pi_1", customer: "cus_1" };
    for (const failure of [new TypeError("pi_1"), "not an error"]) {
      vi.mocked(checkouts.recordCheckoutPaymentIntent).mockRejectedValueOnce(failure);
      vi.mocked(checkouts.recordCheckoutStripeCustomer).mockRejectedValueOnce(failure);
      await events.recordSessionPaymentIntent(db, session, "acct_1", logOutcome);
      await events.recordSessionCustomer(db, session, "acct_1", logOutcome);
    }
    expect(logOutcome.mock.calls).toEqual([
      ["payment_intent_record_failed", { errorCode: "TypeError" }],
      ["customer_record_failed", { errorCode: "TypeError" }],
      ["payment_intent_record_failed", { errorCode: "unknown_error" }],
      ["customer_record_failed", { errorCode: "unknown_error" }],
    ]);
  });
});

describe("applyAccountUpdate", () => {
  const account = {
    id: "acct_1",
    charges_enabled: false,
    payouts_enabled: true,
    details_submitted: true,
    default_currency: "usd",
  };
  const restrictedAt = new Date(Date.UTC(2026, 9, 3));
  const stored = aShopStripeAccount({
    shopId: "shop_1",
    chargesEnabled: false,
    paymentsRestrictedAt: restrictedAt,
  });

  it("tells the owners on the write that turned card payments off", async () => {
    vi.mocked(applyStripeAccountStatus).mockResolvedValue({
      account: stored,
      newlyRestricted: true,
    });
    expect(await events.applyAccountUpdate(db, account)).toBe(true);
    expect(applyStripeAccountStatus).toHaveBeenCalledWith(db, "acct_1", {
      chargesEnabled: false,
      payoutsEnabled: true,
      detailsSubmitted: true,
      defaultCurrency: "usd",
    });
    expect(tellOwnersPaymentsRestricted).toHaveBeenCalledWith(db, {
      shopId: "shop_1",
      restrictedAt,
    });
  });

  it("tells nobody again on a delivery that changed nothing", async () => {
    vi.mocked(applyStripeAccountStatus).mockResolvedValue({
      account: stored,
      newlyRestricted: false,
    });
    expect(await events.applyAccountUpdate(db, account)).toBe(false);
    expect(tellOwnersPaymentsRestricted).not.toHaveBeenCalled();
  });

  it("tells nobody when no account was stored", async () => {
    vi.mocked(applyStripeAccountStatus).mockResolvedValue({ account: null, newlyRestricted: true });
    await events.applyAccountUpdate(db, account);
    expect(tellOwnersPaymentsRestricted).not.toHaveBeenCalled();
  });

  it("takes a one-character account id, the floor", () => {
    expect(events.accountObjectSchema.safeParse({ ...account, id: "a" }).success).toBe(true);
    expect(events.accountObjectSchema.safeParse({ ...account, id: "" }).success).toBe(false);
  });
});

describe("chargeObjectSchema", () => {
  const charge = { id: "c", amount_refunded: 0, currency: "usd" };

  it.each(["p", { id: "p" }])("takes one-character ids and PaymentIntent %o, the floors", (ref) => {
    expect(events.chargeObjectSchema.safeParse({ ...charge, payment_intent: ref }).success).toBe(
      true,
    );
  });

  it("takes a three-letter currency and nothing shorter or longer", () => {
    expect(events.chargeObjectSchema.safeParse({ ...charge, currency: "us" }).success).toBe(false);
    expect(events.chargeObjectSchema.safeParse({ ...charge, currency: "usdx" }).success).toBe(
      false,
    );
  });
});

describe("paidOutcome", () => {
  it("names a fare, a tip and a session DiveDay never opened", () => {
    expect(events.paidOutcome({ purpose: "fare" })).toBe("checkout_paid");
    expect(events.paidOutcome({ purpose: "tip" })).toBe("tip_paid");
    expect(events.paidOutcome(null)).toBe("session_not_found");
  });
});

describe("settleCheckoutPaid", () => {
  const session = {
    id: "cs_1",
    amount_total: 150_000_000,
    currency: "idr",
    total_details: { amount_tax: 300 },
  };

  function settles(
    checkout: BookingCheckout | null,
    outcome: { firstCompletion?: boolean; reportedOverCeiling?: boolean } = {},
  ) {
    vi.mocked(checkouts.markCheckoutPaidBySessionId).mockImplementation(
      async (_db, { outcome: settlement }) => {
        if (settlement) Object.assign(settlement, outcome);
        return checkout;
      },
    );
  }

  it("settles from Stripe's figures and sends the receipt on the first completion of a fare", async () => {
    const fare = aBookingCheckout({ purpose: "fare", status: "completed" });
    settles(fare, { firstCompletion: true, reportedOverCeiling: true });
    expect(await events.settleCheckoutPaid(db, session, "acct_1")).toBe(fare);
    expect(checkouts.markCheckoutPaidBySessionId).toHaveBeenCalledWith(db, {
      stripeSessionId: "cs_1",
      expectedAccountId: "acct_1",
      settledTotalCents: 1_500_000,
      settledTaxCents: 3,
      outcome: expect.anything(),
    });
    expect(sendPartyPaymentReceipt).toHaveBeenCalledWith(db, fare, {
      currency: "idr",
      overCeiling: true,
    });
  });

  it("passes a session with no currency as no currency", async () => {
    settles(aBookingCheckout({ purpose: "fare", status: "completed" }), { firstCompletion: true });
    await events.settleCheckoutPaid(db, { id: "cs_1", amount_total: 900 }, "acct_1");
    expect(vi.mocked(sendPartyPaymentReceipt).mock.calls[0]?.[2]).toEqual({
      currency: null,
      overCeiling: false,
    });
  });

  it.each([
    ["a replayed fare", aBookingCheckout({ purpose: "fare", status: "completed" }), {}],
    ["a tip", aBookingCheckout({ purpose: "tip", status: "completed" }), { firstCompletion: true }],
    ["a session DiveDay never opened", null, { firstCompletion: true }],
  ])("sends no receipt for %s", async (_, checkout, outcome) => {
    settles(checkout, outcome);
    expect(await events.settleCheckoutPaid(db, session, "acct_1")).toBe(checkout);
    expect(sendPartyPaymentReceipt).not.toHaveBeenCalled();
  });
});
