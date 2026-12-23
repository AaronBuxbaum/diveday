import { FLAT_MONTHLY_CENTS, type PlanTerms } from "@/lib/money/billing/pricing-plans";
import type { ShopCurrency } from "@/lib/money/money";
import { earlyAccessPrice } from "@/lib/public-site/marketing";
import { formatMoneyScanned } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { monthlyFeeIn } from "./base-fee";

/**
 * A plan's numbers as the figures copy interpolates (ADR
 * 20261108-configured-pricing). Figures only, never sentences: the words around
 * them are bundle strings, which take these as ICU parameters.
 *
 * Today's flat price renders as `earlyAccessPrice.price`, the published
 * figure, byte for byte; any other amount is formatted in the reader's locale,
 * whole dollars without their cents.
 */

/** A monthly amount in minor units, as the reader reads money. */
export function planMoney(cents: number, locale: string, currency: ShopCurrency = "usd"): string {
  return currency === "usd" && cents === FLAT_MONTHLY_CENTS
    ? earlyAccessPrice.price
    : formatMoneyScanned(cents, currency, locale);
}

/** Basis points as a percentage in the reader's locale: 300 is "3%", 250 is "2.5%". */
export function planPercent(basisPoints: number, locale: string): string {
  return cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(basisPoints / 10_000);
}

/** The ICU parameters every arm-aware string takes. */
export type PlanCopyParams = {
  /** The monthly fee: the flat plan's price, or the percent plan's base fee. */
  price: string;
  base: string;
  percent: string;
  /** `yes` when the percent plan carries a base fee, for `{hasBase, select, …}`. */
  hasBase: "yes" | "no";
  /** `yes` when the plan keeps a share of money taken, for `{hasPercent, select, …}`. */
  hasPercent: "yes" | "no";
};

export function planCopyParams(
  terms: PlanTerms,
  locale: string,
  shopCurrency: ShopCurrency = "usd",
): PlanCopyParams {
  const fee = monthlyFeeIn(terms, shopCurrency);
  const money = planMoney(fee.minorUnits, locale, fee.currency);
  return {
    price: money,
    base: money,
    percent: planPercent(terms.basisPoints, locale),
    hasBase: terms.monthlyCents > 0 ? "yes" : "no",
    hasPercent: terms.basisPoints > 0 ? "yes" : "no",
  };
}
