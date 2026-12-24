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

/** **The percent plan's monthly close** (ADR 20261108-configured-pricing). */
// length-ok: over the limit when the rule was set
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
          const logged = { shopId: shop.id, month: monthKey(month), currency };
          if (statement.reportedAt) {
            summary.alreadyReported += 1;
            continue;
          }
          if (statement.feeCents === 0) {
            await markPricingStatementReported(db, statement.id, now);
            summary.nothingToReport += 1;
            continue;
          }
          const priceId = percentPriceFor(percent, statement.currency);
          if (!provider || !percent || !priceId) {
            summary.notConfigured += 1;
            if (percent && !priceId) log("pricing_close.currency_not_configured", "warn", logged);
            continue;
          }
          if (subscription.subscriptionCurrency !== statement.currency) {
            summary.failed += 1;
            log("pricing_close.subscription_currency_mismatch", "warn", {
              ...logged,
              subscriptionCurrency: subscription.subscriptionCurrency,
            });
            continue;
          }

          if (!live) {
            if (endedAt && endedAt <= statement.coversFrom) {
              summary.failed += 1;
              log("pricing_close.ended_subscription_adjustment", "warn", logged);
              continue;
            }
            const invoiced = await provider.invoiceFinalMonth({
              customerId,
              amountCents: statement.feeCents,
              currency: statement.currency,
              identifier: statement.stripeMeterIdentifier,
              month: monthKey(month),
            });
            if (invoiced.status !== "ok") {
              summary.failed += 1;
              log("pricing_close.final_month_failed", "warn", logged);
              continue;
            }
            await markPricingStatementReported(db, statement.id, now);
            summary.finalMonths += 1;
            continue;
          }

          if (now.getTime() - statement.coversTo.getTime() > METER_WINDOW_MS) {
            if (statement.firstReportAttemptAt) {
              summary.failed += 1;
              log("pricing_close.historical_invoice_required", "warn", logged);
              continue;
            }
            await markPricingReportAttempted(db, statement.id, now);
            const invoiced = await provider.invoiceFinalMonth({
              customerId,
              amountCents: statement.feeCents,
              currency: statement.currency,
              identifier: statement.stripeMeterIdentifier,
              month: monthKey(month),
            });
            if (invoiced.status !== "ok") {
              summary.failed += 1;
              log("pricing_close.historical_invoice_failed", "warn", logged);
              continue;
            }
            await markPricingStatementReported(db, statement.id, now);
            summary.historicalInvoices += 1;
            continue;
          }
          const firstAttempt = statement.firstReportAttemptAt;
          if (firstAttempt && now.getTime() - firstAttempt.getTime() >= REPORT_RECHECK_AFTER_MS) {
            const held = await provider.meterValueReported({
              priceId,
              currency: statement.currency,
              customerId,
              from: statement.coversFrom,
              to: statement.coversTo,
            });
            if (held.status !== "ok") {
              summary.failed += 1;
              log("pricing_close.meter_check_failed", "warn", logged);
              continue;
            }
            if (held.value >= statement.feeCents) {
              await markPricingStatementReported(db, statement.id, now);
              summary.reconciled += 1;
              continue;
            }
            if (held.value > 0) {
              // Part of the fee on the meter is nothing this close sent: a person decides.
              summary.failed += 1;
              log("pricing_close.meter_mismatch", "warn", logged);
              continue;
            }
          }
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
            summary.failed += 1;
            log("pricing_close.report_failed", "warn", logged);
            continue;
          }
          await markPricingStatementReported(db, statement.id, now);
          summary.reported += 1;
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
