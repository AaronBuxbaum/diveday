import { z } from "zod";
import { keyLivemode } from "@/lib/money/payments/payment-sources";
import { fromStripeAmountOrNull } from "@/lib/money/payments/stripe-amounts";
import { stripeAnsweredStatus, stripeRequest } from "@/lib/money/payments/stripe-client";
import { logStripeRequestThrew } from "@/lib/money/payments/stripe-request-log";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";

/**
 * The span and fees of one payout, read off its balance transactions once, after the webhook
 * answered; pages read only the stored row. `unavailable` and `failed` both leave it without either.
 */
export type PayoutSummary =
  | { status: "summarized"; coveredFrom: Date | null; coveredTo: Date | null; feeCents: number }
  | { status: "unavailable" }
  | { status: "failed" };

export interface PayoutSummaryLookup {
  /** Stripe itemizes only an automatic payout; a manual one is read for its own fee alone. */
  summarize(
    stripeAccountId: string,
    payoutId: string,
    options: { automatic: boolean },
  ): Promise<PayoutSummary>;
}

type Fetch = typeof fetch;

/** 100 per page, Stripe's ceiling; twenty pages is two thousand charges in one payout. */
const PAGE_LIMIT = 100;
export const MAX_PAYOUT_SUMMARY_PAGES = 20;

/**
 * The payout's own transactions, which move the money out rather than carry
 * any of it in: never part of the span, never a fee.
 */
const PAYOUT_MOVEMENT_TYPES: ReadonlySet<string> = new Set([
  "payout",
  "payout_cancel",
  "payout_failure",
  "payout_minimum_balance_hold",
  "payout_minimum_balance_release",
]);

const balanceTransactionPageSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      type: z.string().min(1),
      created: z.number().int(),
      fee: z.number().int(),
      // The unit `fee` counts in (src/lib/money/payments/stripe-amounts.ts).
      currency: z.string().min(3).max(3).nullable().optional(),
    }),
  ),
  has_more: z.boolean(),
});

type Span = { earliest: number | null; latest: number | null; feeCents: number };

function addTransaction(
  span: Span,
  transaction: { type: string; created: number; fee: number; currency?: string | null },
) {
  if (PAYOUT_MOVEMENT_TYPES.has(transaction.type)) return;
  span.earliest =
    span.earliest === null ? transaction.created : Math.min(span.earliest, transaction.created);
  span.latest =
    span.latest === null ? transaction.created : Math.max(span.latest, transaction.created);
  span.feeCents += fromStripeAmountOrNull(transaction.fee, transaction.currency) ?? 0;
}

function summarized(span: Span): PayoutSummary {
  return {
    status: "summarized",
    coveredFrom: span.earliest === null ? null : new Date(span.earliest * 1000),
    coveredTo: span.latest === null ? null : new Date(span.latest * 1000),
    feeCents: span.feeCents,
  };
}

export function stripePayoutSummaryLookup(
  config: { secretKey: string },
  fetchImpl: Fetch,
): PayoutSummaryLookup {
  const get = (stripeAccountId: string, query: URLSearchParams) =>
    stripeRequest(config.secretKey, fetchImpl, {
      method: "GET",
      path: `/v1/balance_transactions?${query.toString()}`,
      stripeAccount: stripeAccountId,
    });

  function refused(error: unknown): PayoutSummary {
    const status = stripeAnsweredStatus(error);
    if (status === null) {
      logStripeRequestThrew("summarize_payout", error);
      return { status: "failed" };
    }
    if (status === 429 || status >= 500) return { status: "failed" };
    log("stripe_payout_summary.refused", "warn", { httpStatus: status });
    return { status: "unavailable" };
  }

  /** Stripe refuses `payout=` here, but the payout's own transaction (`source=po_…`) carries its fee. */
  async function summarizeOwnFee(
    stripeAccountId: string,
    payoutId: string,
  ): Promise<PayoutSummary> {
    let answer: unknown;
    try {
      answer = await get(
        stripeAccountId,
        new URLSearchParams({ source: payoutId, limit: String(PAGE_LIMIT) }),
      );
    } catch (error) {
      return refused(error);
    }
    const parsed = balanceTransactionPageSchema.safeParse(answer);
    if (!parsed.success) return { status: "failed" };
    // A payout has one balance transaction; a list that says there is more
    // is not the shape this reads, so it records no fee rather than a part.
    if (parsed.data.has_more || parsed.data.data.length === 0) return { status: "unavailable" };
    const feeCents = parsed.data.data.reduce(
      (sum, transaction) =>
        sum + (fromStripeAmountOrNull(transaction.fee, transaction.currency) ?? 0),
      0,
    );
    return { status: "summarized", coveredFrom: null, coveredTo: null, feeCents };
  }

  return {
    async summarize(stripeAccountId, payoutId, { automatic }) {
      if (!automatic) return summarizeOwnFee(stripeAccountId, payoutId);
      const span: Span = { earliest: null, latest: null, feeCents: 0 };
      let startingAfter: string | null = null;
      for (let page = 0; page < MAX_PAYOUT_SUMMARY_PAGES; page += 1) {
        const query = new URLSearchParams({ payout: payoutId, limit: String(PAGE_LIMIT) });
        if (startingAfter) query.set("starting_after", startingAfter);
        let answer: unknown;
        try {
          answer = await get(stripeAccountId, query);
        } catch (error) {
          return refused(error);
        }
        const parsed = balanceTransactionPageSchema.safeParse(answer);
        if (!parsed.success) return { status: "failed" };
        for (const transaction of parsed.data.data) addTransaction(span, transaction);
        const last = parsed.data.data.at(-1);
        if (!parsed.data.has_more || !last) return summarized(span);
        startingAfter = last.id;
      }
      // A total off part of the list would be a wrong number an owner reconciles against.
      log("stripe_payout_summary.too_long", "warn", { pages: MAX_PAYOUT_SUMMARY_PAGES });
      return { status: "unavailable" };
    },
  };
}

const disabledPayoutSummaryLookup: PayoutSummaryLookup = {
  async summarize() {
    return { status: "unavailable" };
  },
};

/**
 * The lookup the platform key allows for an event of the given mode, on the
 * rule `paymentSourceLookupFromEnvironment` keeps: a key of the other mode
 * cannot see the payout, so it is never asked.
 */
export function payoutSummaryLookupFromEnvironment(
  env: Environment = liveEnvironment(),
  fetchImpl: Fetch = fetch,
  event: { livemode?: boolean } = {},
): PayoutSummaryLookup {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) return disabledPayoutSummaryLookup;
  const mode = keyLivemode(secretKey);
  if (event.livemode !== undefined && mode !== null && mode !== event.livemode) {
    return disabledPayoutSummaryLookup;
  }
  return stripePayoutSummaryLookup({ secretKey }, fetchImpl);
}
