/**
 * DiveDay's stored minor units and Stripe's, which are not always the same
 * count (evaluation 2026-12, money-ai-01).
 *
 * DiveDay counts a currency in its CLDR minor unit (`currencyFractionDigits`,
 * `src/lib/money/money.ts`): whole rupiah, whole yen. Stripe keeps its own table and
 * it disagrees for a few currencies: IDR has no decimals in CLDR but Stripe
 * takes it as a two-decimal currency, so Rp 1,500,000 stored as `1500000` and
 * sent unchanged was charged as Rp 15,000. Every amount that crosses to or from
 * Stripe goes through this file, so the disagreement lives in one place.
 *
 * Stripe's digits come from its published lists, not from `Intl`: the two
 * sources are the point of disagreement, so neither may be derived from the
 * other. ISK and UGX are left off the zero-decimal list on purpose: Stripe's
 * API still takes both as two-decimal amounts ending in 00.
 * https://docs.stripe.com/currencies#zero-decimal
 */

import { currencyFractionDigits } from "@/lib/money/money";

/** Currencies Stripe's API counts in whole units. */
export const STRIPE_ZERO_DECIMAL = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);

/**
 * Currencies Stripe's API counts in thousandths, whose amounts must also end in
 * 0. None is offered to a shop; offering one means rounding to tens here first.
 */
export const STRIPE_THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

/** How many decimals Stripe's API counts this currency in. */
export function stripeFractionDigits(currency: string): number {
  const code = currency.toLowerCase();
  if (STRIPE_ZERO_DECIMAL.has(code)) return 0;
  if (STRIPE_THREE_DECIMAL.has(code)) return 3;
  return 2;
}

/**
 * Stripe's units per DiveDay unit: 1 where the two agree, 100 for IDR. A
 * currency Stripe counts coarser than CLDR is never offered to a shop (the
 * contract test in stripe-amounts.test.ts pins every offered one), so it reads
 * as 1 rather than failing a webhook about money that already moved.
 */
export function stripeUnitsPerMinorUnit(currency: string): number {
  const gap = stripeFractionDigits(currency) - currencyFractionDigits(currency);
  return 10 ** Math.max(gap, 0);
}

/** A stored amount as the integer Stripe's API takes. */
export function toStripeAmount(minorUnits: number, currency: string): number {
  return minorUnits * stripeUnitsPerMinorUnit(currency);
}

/**
 * An amount Stripe reported, in DiveDay's stored unit. Rounds, because Stripe
 * Tax can compute a fraction of a rupiah, and a stored amount is whole.
 */
export function fromStripeAmount(stripeAmount: number, currency: string): number {
  const factor = stripeUnitsPerMinorUnit(currency);
  return factor === 1 ? stripeAmount : Math.round(stripeAmount / factor);
}

/** {@link fromStripeAmount} for a nullable figure, keeping "no figure" as null. */
export function fromStripeAmountOrNull(
  stripeAmount: number | null | undefined,
  currency: string | null | undefined,
): number | null {
  if (stripeAmount === null || stripeAmount === undefined) return null;
  return currency ? fromStripeAmount(stripeAmount, currency) : stripeAmount;
}
