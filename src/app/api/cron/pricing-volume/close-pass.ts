import type { AppDb } from "@/db/client";
import { recheckCollectionReview } from "@/db/money/checkouts";
import {
  type BillingProvider,
  type PercentBillingConfig,
  percentPriceFor,
} from "@/features/money/billing";
import {
  closePricingMonth,
  collectionCurrencies,
  listBillableShops,
  markPricingReportAttempted,
  markPricingStatementReported,
  pricingMonthsToClose,
} from "@/features/money/pricing-volume";
import {
  holdsLiveSubscription,
  type ShopSubscriptionRow,
  shopPricing,
  soldPricing,
} from "@/features/money/shop-subscriptions";
import type { PricingConfig } from "@/lib/money/billing/pricing-plans";
import { billableFrom } from "@/lib/money/billing/standing";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { log } from "@/lib/platform/log";
import { addMonths, type MonthRef, monthKey } from "@/lib/time/calendar";
import { utcToWallTime } from "@/lib/time/zoned";

export type PricingClosePassSummary = {
  /** Percent-plan shops whose last month was read: a live subscription, or one that ended in it. */
  closed: number;
  reported: number;
  alreadyReported: number;
  /** A report whose answer was lost, found on the meter and stamped with nothing re-sent. */
  reconciled: number;
  /** A subscription that ended inside the month, its fee invoiced on its own. */
  finalMonths: number;
  historicalInvoices: number;
  /** A month whose fee was zero: stamped with nothing sent. */
  nothingToReport: number;
  /** Statements written but not reported: the meter, or its price in the statement's currency, is not configured. */
  notConfigured: number;
  failed: number;
};

/** How long after a statement's first send the close asks the meter before it sends again. */
const REPORT_RECHECK_AFTER_MS = 20 * 60 * 60 * 1000;
const METER_WINDOW_MS = 34 * 24 * 60 * 60 * 1000;

/** The shop-local month that ended most recently before `now`. */
export function lastClosedMonth(now: Date, timeZone: string): MonthRef {
  const wall = utcToWallTime(now, timeZone);
  return addMonths({ year: wall.year, month: wall.month }, -1);
}

/**
 * When a subscription ended, for one that is over: Stripe's own time on the
 * last subscription event applied, which for a canceled one is its end.
 */
function subscriptionEndedAt(subscription: ShopSubscriptionRow): Date | null {
  if (!subscription.stripeSubscriptionId || subscription.stripeStatus !== "canceled") return null;
  return subscription.lastSubscriptionEventAt;
}

type CloseProvider = Pick<
  BillingProvider,
  "reportMeterEvent" | "meterValueReported" | "invoiceFinalMonth"
>;

type Statement = Awaited<ReturnType<typeof closePricingMonth>>;

/** The one count a closed month's statement adds to. */
type StatementOutcome = Exclude<keyof PricingClosePassSummary, "closed">;

type StatementContext = {
  now: Date;
  provider: CloseProvider | null;
  percent: PercentBillingConfig | null;
  customerId: string;
  subscriptionCurrency: ShopSubscriptionRow["subscriptionCurrency"];
  /** Null while the subscription is live. */
  ended: { at: Date } | null;
  month: MonthRef;
  logged: { shopId: string; month: string; currency: string };
};

/** What a statement with a fee is sent through, once everything it needs is configured. */
type Sending = StatementContext & {
  provider: CloseProvider;
  percent: PercentBillingConfig;
  priceId: string;
};

async function settleStatement(
  db: AppDb,
  statement: Statement,
  context: StatementContext,
): Promise<StatementOutcome> {
  const { now, provider, percent, ended, logged } = context;
  if (statement.reportedAt) return "alreadyReported";
  if (statement.feeCents === 0) {
    await markPricingStatementReported(db, statement.id, now);
    return "nothingToReport";
  }
  const priceId = percentPriceFor(percent, statement.currency);
  if (!provider || !percent || !priceId) {
    if (percent && !priceId) log("pricing_close.currency_not_configured", "warn", logged);
    return "notConfigured";
  }
  if (context.subscriptionCurrency !== statement.currency) {
    log("pricing_close.subscription_currency_mismatch", "warn", {
      ...logged,
      subscriptionCurrency: context.subscriptionCurrency,
    });
    return "failed";
  }
  const sending = { ...context, provider, percent, priceId };
  if (ended) {
    if (ended.at <= statement.coversFrom) {
      log("pricing_close.ended_subscription_adjustment", "warn", logged);
      return "failed";
    }
    return invoiceStatement(db, statement, sending, {
      sent: "finalMonths",
      refusedAs: "pricing_close.final_month_failed",
    });
  }
  if (now.getTime() - statement.coversTo.getTime() > METER_WINDOW_MS) {
    if (statement.firstReportAttemptAt) {
      log("pricing_close.historical_invoice_required", "warn", logged);
      return "failed";
    }
    await markPricingReportAttempted(db, statement.id, now);
    return invoiceStatement(db, statement, sending, {
      sent: "historicalInvoices",
      refusedAs: "pricing_close.historical_invoice_failed",
    });
  }
  return (
    (await settleEarlierReport(db, statement, sending)) ?? meterStatement(db, statement, sending)
  );
}

/** Bills the fee as an invoice of its own, for a month the meter no longer takes. */
async function invoiceStatement(
  db: AppDb,
  statement: Statement,
  { now, provider, customerId, month, logged }: Sending,
  {
    sent,
    refusedAs,
  }: {
    sent: "finalMonths" | "historicalInvoices";
    refusedAs: "pricing_close.final_month_failed" | "pricing_close.historical_invoice_failed";
  },
): Promise<StatementOutcome> {
  const invoiced = await provider.invoiceFinalMonth({
    customerId,
    amountCents: statement.feeCents,
    currency: statement.currency,
    identifier: statement.stripeMeterIdentifier,
    month: monthKey(month),
  });
  if (invoiced.status !== "ok") {
    log(refusedAs, "warn", logged);
    return "failed";
  }
  await markPricingStatementReported(db, statement.id, now);
  return sent;
}

/** Asks the meter about a send whose answer was lost long ago; null when it is still to be sent. */
async function settleEarlierReport(
  db: AppDb,
  statement: Statement,
  { now, provider, customerId, priceId, logged }: Sending,
): Promise<StatementOutcome | null> {
  const firstAttempt = statement.firstReportAttemptAt;
  if (!firstAttempt || now.getTime() - firstAttempt.getTime() < REPORT_RECHECK_AFTER_MS) {
    return null;
  }
  const held = await provider.meterValueReported({
    priceId,
    currency: statement.currency,
    customerId,
    from: statement.coversFrom,
    to: statement.coversTo,
  });
  if (held.status !== "ok") {
    log("pricing_close.meter_check_failed", "warn", logged);
    return "failed";
  }
  if (held.value >= statement.feeCents) {
    await markPricingStatementReported(db, statement.id, now);
    return "reconciled";
  }
  if (held.value > 0) {
    // Part of the fee on the meter is nothing this close sent: a person decides.
    log("pricing_close.meter_mismatch", "warn", logged);
    return "failed";
  }
  return null;
}

async function meterStatement(
  db: AppDb,
  statement: Statement,
  { now, provider, percent, customerId, logged }: Sending,
): Promise<StatementOutcome> {
  await markPricingReportAttempted(db, statement.id, now);
  const outcome = await provider.reportMeterEvent({
    eventName: percent.meterEventName,
    customerId,
    valueCents: statement.feeCents,
    currency: statement.currency,
    identifier: statement.stripeMeterIdentifier,
    timestamp: new Date(statement.coversTo.getTime() - 60_000),
  });
  if (outcome.status !== "ok") {
    log("pricing_close.report_failed", "warn", logged);
    return "failed";
  }
  await markPricingStatementReported(db, statement.id, now);
  return "reported";
}

/** **The percent plan's monthly close** (ADR 20261108-configured-pricing). */
export async function closePercentMonths(
  db: AppDb,
  options: {
    now: Date;
    config: PricingConfig;
    provider: CloseProvider | null;
    percent: PercentBillingConfig | null;
    /**
     * Re-reads Stripe for a checkout held for review before a month closes,
     * so a confirmed amount is billed in this close rather than a later one.
     */
    checkout?: Pick<CheckoutProvider, "retrieveCheckoutSession"> | null;
  },
): Promise<PricingClosePassSummary> {
  const summary: PricingClosePassSummary = {
    closed: 0,
    reported: 0,
    alreadyReported: 0,
    reconciled: 0,
    finalMonths: 0,
    historicalInvoices: 0,
    nothingToReport: 0,
    notConfigured: 0,
    failed: 0,
  };
  const { now, provider, percent } = options;
  for (const { shop, subscription } of await listBillableShops(db)) {
    const customerId = subscription.stripeCustomerId;
    if (!customerId) continue;
    const lastMonth = lastClosedMonth(now, shop.timezone);
    const live = holdsLiveSubscription(subscription);
    const endedAt = live ? null : subscriptionEndedAt(subscription);
    if (!live && !endedAt) continue;
    const terms = live
      ? shopPricing(subscription, options.config)
      : soldPricing(subscription, options.config);
    if (terms.plan !== "percent_of_volume") continue;
    for (const currency of await collectionCurrencies(db, shop.id)) {
      if (options.checkout) {
        try {
          await recheckCollectionReview(db, shop.id, currency, options.checkout);
        } catch {
          // The close below still refuses the month while a checkout is held.
          log("pricing_close.review_recheck_failed", "warn", { shopId: shop.id, currency });
        }
      }
      for (const month of await pricingMonthsToClose(
        db,
        shop.id,
        currency,
        lastMonth,
        shop.timezone,
      )) {
        try {
          const statement = await closePricingMonth(db, {
            currency,
            now,
            shopId: shop.id,
            month,
            timeZone: shop.timezone,
            terms,
            // Card-less money stays free: nothing before the card was added.
            freeUntil: billableFrom({
              now,
              timeZone: shop.timezone,
              freeTermEndsOn: subscription.freeTermEndsOn,
              subscribedAt: subscription.subscribedAt,
            }),
            endedAt,
          });
          summary.closed += 1;
          const outcome = await settleStatement(db, statement, {
            now,
            provider,
            percent,
            customerId,
            subscriptionCurrency: subscription.subscriptionCurrency,
            ended: endedAt && { at: endedAt },
            month,
            logged: { shopId: shop.id, month: monthKey(month), currency },
          });
          summary[outcome] += 1;
        } catch {
          summary.failed += 1;
          log("pricing_close.statement_failed", "error", {
            shopId: shop.id,
            month: monthKey(month),
            currency,
          });
          // Never close past a failed month: repaired evidence belongs to its original month.
          break;
        }
      }
    }
  }
  return summary;
}
