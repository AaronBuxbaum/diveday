import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import type { StripeWebhookEvent } from "./webhook";

// A paid payout's summary runs after the response; `settleAfter` is Next finishing it.
const deferredWork = vi.hoisted(() => ({ pending: [] as Promise<unknown>[] }));
vi.mock("next/server", () => ({
  after: (task: () => unknown) => {
    deferredWork.pending.push(Promise.resolve().then(task));
  },
}));
vi.mock("@/features/money/payouts", () => ({
  recordStripePayout: vi.fn(),
  summarizeStripePayout: vi.fn(),
}));
vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));
vi.mock("./payout-summary", () => ({ payoutSummaryLookupFromEnvironment: vi.fn(() => ({})) }));
// `Intl` knows no one-letter currency; the schema's own floor is what these tests pin.
vi.mock("@/lib/money/payments/stripe-amounts", () => ({
  fromStripeAmount: (amount: number) => amount,
}));

const { recordStripePayout, summarizeStripePayout } = await import("@/features/money/payouts");
const { log } = await import("@/lib/platform/log");
const { applyPayoutEvent } = await import("./payout-event");

const db = {} as AppDb;
const OCCURRED_AT = new Date(Date.UTC(2026, 9, 3, 12));

function payoutEvent(object: Record<string, unknown>): StripeWebhookEvent {
  return {
    id: "evt_1",
    type: "payout.paid",
    account: "acct_1",
    livemode: true,
    data: {
      object: {
        id: "po_1",
        amount: 12_000,
        currency: "usd",
        arrival_date: 1_790_000_000,
        status: "paid",
        automatic: true,
        ...object,
      },
    },
  };
}

function recordedNeedingSummary() {
  vi.mocked(recordStripePayout).mockResolvedValue({
    status: "recorded",
    payout: {} as never,
    needsSummary: true,
  });
}

async function settleAfter() {
  await Promise.all(deferredWork.pending.splice(0));
}

afterEach(() => {
  vi.clearAllMocks();
  deferredWork.pending.length = 0;
});

describe("applyPayoutEvent", () => {
  it("refuses a payout without a currency as malformed and records nothing", async () => {
    const outcome = await applyPayoutEvent(db, payoutEvent({ currency: "" }), OCCURRED_AT, true);
    expect(outcome).toBe("malformed_payload");
    expect(recordStripePayout).not.toHaveBeenCalled();
  });

  it("refuses a status no payout event carries as malformed and records nothing", async () => {
    const outcome = await applyPayoutEvent(
      db,
      payoutEvent({ status: "in_transit" }),
      OCCURRED_AT,
      true,
    );
    expect(outcome).toBe("malformed_payload");
    expect(recordStripePayout).not.toHaveBeenCalled();
  });

  it("records a payout whose id and currency are one character, the schema's minimum", async () => {
    vi.mocked(recordStripePayout).mockResolvedValue({ status: "stale" });
    const outcome = await applyPayoutEvent(
      db,
      payoutEvent({ id: "p", currency: "x" }),
      OCCURRED_AT,
      true,
    );
    expect(outcome).toBe("stale_payout_event");
    expect(recordStripePayout).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        stripeAccountId: "acct_1",
        payout: expect.objectContaining({ id: "p", currency: "x" }),
      }),
    );
  });

  it("logs a failed summary run by its event alone, with no payout detail", async () => {
    recordedNeedingSummary();
    vi.mocked(summarizeStripePayout).mockResolvedValue("failed");
    expect(await applyPayoutEvent(db, payoutEvent({}), OCCURRED_AT, true)).toBe("payout_recorded");
    await settleAfter();
    expect(summarizeStripePayout).toHaveBeenCalledWith(db, expect.anything(), {
      stripeAccountId: "acct_1",
      payoutId: "po_1",
      automatic: true,
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("stripe_webhook.payout_summary_failed", "error", {});
  });

  it("logs nothing when the summary run succeeds", async () => {
    recordedNeedingSummary();
    vi.mocked(summarizeStripePayout).mockResolvedValue("summarized");
    await applyPayoutEvent(db, payoutEvent({}), OCCURRED_AT, true);
    await settleAfter();
    expect(summarizeStripePayout).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a thrown summary by its error class token only, never the message", async () => {
    recordedNeedingSummary();
    vi.mocked(summarizeStripePayout).mockRejectedValue(new TypeError("po_1 acct_1 secret detail"));
    await applyPayoutEvent(db, payoutEvent({}), OCCURRED_AT, true);
    await settleAfter();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("stripe_webhook.payout_summary_failed", "error", {
      errorCode: "TypeError",
    });
    expect(JSON.stringify(vi.mocked(log).mock.calls)).not.toMatch(/po_1|acct_1|secret/);
  });
  it("refuses an event with no account and records nothing", async () => {
    const event = { ...payoutEvent({}), account: undefined };
    expect(await applyPayoutEvent(db, event, OCCURRED_AT, true)).toBe("missing_account");
    expect(recordStripePayout).not.toHaveBeenCalled();
  });

  it("records Stripe's arrival day as an instant and a manual payout as not automatic", async () => {
    vi.mocked(recordStripePayout).mockResolvedValue({ status: "stale" });
    const event = payoutEvent({ automatic: undefined, status: "failed", failure_code: "" });
    await applyPayoutEvent(db, event, OCCURRED_AT, true);
    expect(recordStripePayout).toHaveBeenCalledWith(db, {
      stripeAccountId: "acct_1",
      occurredAt: OCCURRED_AT,
      payout: {
        id: "po_1",
        amountCents: 12_000,
        currency: "usd",
        status: "failed",
        arrivalDate: new Date(1_790_000_000_000),
        automatic: false,
        failureCode: "",
      },
    });
  });

  it("asks Stripe nothing about a recorded payout that needs no summary", async () => {
    vi.mocked(recordStripePayout).mockResolvedValue({
      status: "recorded",
      payout: {} as never,
      needsSummary: false,
    });
    expect(await applyPayoutEvent(db, payoutEvent({}), OCCURRED_AT, true)).toBe("payout_recorded");
    await settleAfter();
    expect(summarizeStripePayout).not.toHaveBeenCalled();
  });

  it("answers a payout on an account DiveDay does not know", async () => {
    vi.mocked(recordStripePayout).mockResolvedValue({ status: "not_found" });
    expect(await applyPayoutEvent(db, payoutEvent({}), OCCURRED_AT, true)).toBe(
      "payout_account_not_found",
    );
  });
});
