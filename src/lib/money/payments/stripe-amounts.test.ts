import { describe, expect, it } from "vitest";
import { currencyFractionDigits, SHOP_CURRENCIES } from "@/lib/money/money";
import {
  fromStripeAmount,
  fromStripeAmountOrNull,
  STRIPE_THREE_DECIMAL,
  STRIPE_ZERO_DECIMAL,
  stripeFractionDigits,
  stripeUnitsPerMinorUnit,
  toStripeAmount,
} from "./stripe-amounts";

describe("toStripeAmount and fromStripeAmount", () => {
  it.each([
    // Two-decimal in both: unchanged.
    ["usd", 13_000, 13_000],
    ["eur", 4_550, 4_550],
    // Zero-decimal in both: unchanged.
    ["jpy", 5_000, 5_000],
    // Whole rupiah in DiveDay, hundredths in Stripe: Rp 1,500,000.
    ["idr", 1_500_000, 150_000_000],
    // Stripe's two-decimal special cases DiveDay does not offer yet.
    ["isk", 12_000, 1_200_000],
    ["ugx", 50_000, 5_000_000],
    // Three-decimal in both: unchanged (Stripe also wants the last digit 0).
    ["kwd", 12_340, 12_340],
  ])("%s: stored %i is %i in Stripe, and back", (currency, stored, stripe) => {
    expect(toStripeAmount(stored, currency)).toBe(stripe);
    expect(fromStripeAmount(stripe, currency)).toBe(stored);
  });

  it("charges an Indonesian dive at its price, not a hundredth of it", () => {
    expect(toStripeAmount(1_500_000, "IDR")).toBe(150_000_000);
  });

  it("rounds a fraction of a rupiah Stripe Tax computed to a whole stored rupiah", () => {
    expect(fromStripeAmount(16_500_050, "idr")).toBe(165_001);
    expect(fromStripeAmount(16_500_049, "idr")).toBe(165_000);
  });

  it("keeps a missing figure missing, and reads a figure with no currency as given", () => {
    expect(fromStripeAmountOrNull(null, "idr")).toBeNull();
    expect(fromStripeAmountOrNull(undefined, "idr")).toBeNull();
    expect(fromStripeAmountOrNull(150_000_000, "idr")).toBe(1_500_000);
    expect(fromStripeAmountOrNull(4_200, null)).toBe(4_200);
  });
});

/**
 * The contract between Stripe's published currency lists and the shop picker:
 * a currency added to `SHOP_CURRENCIES` must convert, and only IDR may differ.
 */
describe("every shop currency against Stripe's decimals", () => {
  it.each(SHOP_CURRENCIES.map((currency) => [currency]))("%s converts losslessly", (currency) => {
    const factor = stripeUnitsPerMinorUnit(currency);
    expect([1, 100]).toContain(factor);
    expect(fromStripeAmount(toStripeAmount(987_654, currency), currency)).toBe(987_654);
  });

  it("names IDR as the one offered currency Stripe counts differently", () => {
    const differ = SHOP_CURRENCIES.filter((currency) => stripeUnitsPerMinorUnit(currency) !== 1);
    expect(differ).toEqual(["idr"]);
  });

  it("offers no three-decimal currency, whose Stripe amounts must end in 0", () => {
    expect(SHOP_CURRENCIES.filter((currency) => STRIPE_THREE_DECIMAL.has(currency))).toEqual([]);
  });

  it("agrees with CLDR on every zero-decimal currency DiveDay offers", () => {
    for (const currency of SHOP_CURRENCIES.filter((code) => STRIPE_ZERO_DECIMAL.has(code))) {
      expect(currencyFractionDigits(currency)).toBe(0);
    }
  });

  it("reads Stripe's digits case-insensitively", () => {
    expect(stripeFractionDigits("JPY")).toBe(0);
    expect(stripeFractionDigits("KWD")).toBe(3);
    expect(stripeFractionDigits("IDR")).toBe(2);
  });
});
