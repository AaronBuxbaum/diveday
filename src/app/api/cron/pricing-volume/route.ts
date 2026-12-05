import { getDb } from "@/db/client";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import {
  billingProviderFromEnvironment,
  percentBillingFromEnvironment,
} from "@/features/money/billing";
import { pricingConfig } from "@/features/money/pricing-flags";
import { cronRoute } from "@/features/platform/cron-route";
import { PRICING_CLOSE_CRONTAB } from "@/lib/money/billing/pricing-plans";
import { nowDate } from "@/lib/time/clock";
import { closePercentMonths } from "./close-pass";

/** One statement and at most one Stripe call per percent-plan shop. */
export const maxDuration = 300;

/**
 * **The percent plan's monthly close** (ADR 20261022-pricing-ab-test): last
 * month's statement for each percent-plan shop, and its fee reported to
 * Stripe's meter (`closePercentMonths`). Idempotent, so each later run retries
 * what an earlier one could not report and changes nothing else. A run that
 * left any month unreported checks in as an error, so Sentry pages.
 */
export const GET = cronRoute({
  id: "pricing-volume",
  crontab: PRICING_CLOSE_CRONTAB,
  run: async () =>
    closePercentMonths(await getDb(), {
      now: nowDate(),
      config: pricingConfig(),
      provider: billingProviderFromEnvironment(),
      percent: percentBillingFromEnvironment(),
      checkout: checkoutProviderFromEnvironment(),
    }),
  healthy: (summary) => summary.failed === 0,
});
