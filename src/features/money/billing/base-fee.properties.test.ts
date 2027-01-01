import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { PRICING_BOUNDS } from "@/lib/money/billing/pricing-plans";
import { majorToMinor, SHOP_CURRENCIES } from "@/lib/money/money";
import { property } from "@/test/property";
import { BASE_FEE_RATES, monthlyFeeIn } from "./base-fee";

const arbCents = fc.integer(PRICING_BOUNDS.monthlyCents);
const arbCurrency = fc.constantFrom(...SHOP_CURRENCIES.filter((code) => code !== "usd"));
const fee = (monthlyCents: number, currency: (typeof SHOP_CURRENCIES)[number]) =>
  monthlyFeeIn({ plan: "percent_of_volume", monthlyCents, basisPoints: 100 }, currency).minorUnits;

describe("monthlyFeeIn", () => {
  property(
    "is a whole number of the currency's steps, zero only for a zero fee",
    [arbCents, arbCurrency],
    (cents, currency) => {
      const step = majorToMinor(BASE_FEE_RATES[currency].roundTo, currency);
      const amount = fee(cents, currency);
      expect(Number.isSafeInteger(amount)).toBe(true);
      expect(amount % step).toBe(0);
      expect(amount === 0).toBe(cents === 0);
    },
  );

  property(
    "never falls as the dollar fee rises",
    [arbCents, arbCents, arbCurrency],
    (a, b, currency) => {
      expect(fee(Math.min(a, b), currency)).toBeLessThanOrEqual(fee(Math.max(a, b), currency));
    },
  );
});
