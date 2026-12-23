import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { majorToMinor, type ShopCurrency } from "@/lib/money/money";

type BaseFeeRate = { perUsd: number; roundTo: number };

// H-20261223-base-fee-per-currency
export const BASE_FEE_RATES: Record<Exclude<ShopCurrency, "usd">, BaseFeeRate> = {
  eur: { perUsd: 0.9355, roundTo: 1 },
  gbp: { perUsd: 0.7821, roundTo: 1 },
  cad: { perUsd: 1.4355, roundTo: 1 },
  aud: { perUsd: 1.5396, roundTo: 1 },
  nzd: { perUsd: 1.8587, roundTo: 1 },
  mxn: { perUsd: 20.0315, roundTo: 10 },
  brl: { perUsd: 5.6769, roundTo: 5 },
  thb: { perUsd: 34.0954, roundTo: 50 },
  idr: { perUsd: 18_430.45, roundTo: 10_000 },
  php: { perUsd: 64.2254, roundTo: 50 },
  myr: { perUsd: 4.1755, roundTo: 5 },
  sgd: { perUsd: 1.3011, roundTo: 1 },
  jpy: { perUsd: 161.6838, roundTo: 100 },
  egp: { perUsd: 53.93, roundTo: 50 },
  zar: { perUsd: 17.8659, roundTo: 10 },
  ils: { perUsd: 3.3508, roundTo: 5 },
  chf: { perUsd: 0.865, roundTo: 1 },
  dkk: { perUsd: 6.9932, roundTo: 5 },
  nok: { perUsd: 9.9242, roundTo: 10 },
  sek: { perUsd: 10.529, roundTo: 10 },
};

export type MonthlyFee = { currency: ShopCurrency; minorUnits: number };

export function monthlyFeeIn(terms: PlanTerms, shopCurrency: ShopCurrency): MonthlyFee {
  if (terms.plan === "flat_monthly" || shopCurrency === "usd") {
    return { currency: "usd", minorUnits: terms.monthlyCents };
  }
  if (terms.monthlyCents <= 0) return { currency: shopCurrency, minorUnits: 0 };
  const { perUsd, roundTo } = BASE_FEE_RATES[shopCurrency];
  const steps = Math.max(1, Math.round((terms.monthlyCents * perUsd) / 100 / roundTo));
  return { currency: shopCurrency, minorUnits: majorToMinor(steps * roundTo, shopCurrency) };
}
