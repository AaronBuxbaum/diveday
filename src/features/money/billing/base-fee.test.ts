import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { currencyFractionDigits, SHOP_CURRENCIES, type ShopCurrency } from "@/lib/money/money";
import { BASE_FEE_RATES, monthlyFeeIn } from "./base-fee";

const percent = (monthlyCents: number) =>
  ({ plan: "percent_of_volume", monthlyCents, basisPoints: 100 }) as const;

const TWENTY_NINE_DOLLARS: Record<ShopCurrency, number> = {
  usd: 2_900,
  eur: 2_700,
  gbp: 2_300,
  cad: 4_200,
  aud: 4_500,
  nzd: 5_400,
  mxn: 58_000,
  brl: 16_500,
  thb: 100_000,
  idr: 530_000,
  php: 185_000,
  myr: 12_000,
  sgd: 3_800,
  jpy: 4_700,
  egp: 155_000,
  zar: 52_000,
  ils: 9_500,
  chf: 2_500,
  dkk: 20_500,
  nok: 29_000,
  sek: 31_000,
};

describe("the percent plan's base fee in a shop's currency", () => {
  it.each(SHOP_CURRENCIES)("prices $29 a month in %s minor units", (currency) => {
    expect(monthlyFeeIn(percent(2_900), currency)).toEqual({
      currency,
      minorUnits: TWENTY_NINE_DOLLARS[currency],
    });
  });

  it("covers zero-decimal and two-decimal currencies, the only two kinds a shop may choose", () => {
    expect(new Set(SHOP_CURRENCIES.map(currencyFractionDigits))).toEqual(new Set([0, 2]));
    expect(currencyFractionDigits("jpy")).toBe(0);
    expect(currencyFractionDigits("eur")).toBe(2);
  });

  it("holds the rates and rounding steps the decision record lists", () => {
    const record = readFileSync(
      "docs/product/human-decisions/H-20261223-base-fee-per-currency.md",
      "utf8",
    );
    const listed = [...record.matchAll(/^\| ([A-Z]{3}) \| ([\d.,]+) \| ([\d.,]+) \|/gm)].map(
      ([, code, perUsd, roundTo]) => [
        code?.toLowerCase(),
        {
          perUsd: Number(perUsd?.replaceAll(",", "")),
          roundTo: Number(roundTo?.replaceAll(",", "")),
        },
      ],
    );
    expect(Object.fromEntries(listed)).toEqual(BASE_FEE_RATES);
  });

  it("keeps a dollar shop's fee to the cent", () => {
    expect(monthlyFeeIn(percent(2_950), "usd").minorUnits).toBe(2_950);
  });

  it("charges nothing for no base fee, and one step for the smallest one", () => {
    expect(monthlyFeeIn(percent(0), "jpy")).toEqual({ currency: "jpy", minorUnits: 0 });
    expect(monthlyFeeIn(percent(1), "jpy")).toEqual({ currency: "jpy", minorUnits: 100 });
    expect(monthlyFeeIn(percent(1), "eur")).toEqual({ currency: "eur", minorUnits: 100 });
  });

  it("leaves the flat plan in dollars, whatever the shop collects", () => {
    expect(
      monthlyFeeIn({ plan: "flat_monthly", monthlyCents: 9_900, basisPoints: 0 }, "jpy"),
    ).toEqual({ currency: "usd", minorUnits: 9_900 });
  });
});
