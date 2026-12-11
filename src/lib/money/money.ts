/**
 * The shop's currency, and the arithmetic that depends on it (docs ADR
 * 20260731-shop-currency).
 *
 * DiveDay stores every amount as an integer count of the currency's **minor
 * unit** in a `*_cents` column. "Cents" is this codebase's word for that unit,
 * not a claim that there are always a hundred of them to the major unit: a
 * zero-decimal currency like JPY stores whole yen, so ¥5000 is `5000`, not
 * `500000`. Anything converting between the stored integer and a human number
 * goes through this module rather than a literal `100`.
 *
 * Stripe uses the same lowercase ISO 4217 spelling and mostly the same minor
 * unit, but not always (IDR is whole rupiah here and hundredths to Stripe), so
 * every amount crossing to or from Stripe goes through
 * `src/lib/money/payments/stripe-amounts.ts`.
 */

import { cachedFormatter } from "@/lib/time/intl-cache";

/**
 * Currencies a shop may choose. Deliberately a curated list rather than all of
 * ISO 4217: it is the picker's contents, and every entry is somewhere dive
 * shops actually operate. Lowercase to match Stripe (and the existing
 * `shop_stripe_accounts.default_currency`).
 *
 * Adding one is a one-line change — but check Stripe supports it as a
 * settlement currency for the country in question first, since a shop that
 * picks a currency its connected account can't settle gets a mismatch warning
 * and a refused checkout, not a silent conversion.
 */
export const SHOP_CURRENCIES = [
  "usd",
  "eur",
  "gbp",
  "cad",
  "aud",
  "nzd",
  "mxn",
  "brl",
  "thb",
  "idr",
  "php",
  "myr",
  "sgd",
  "jpy",
  "egp",
  "zar",
  "ils",
  "chf",
  "dkk",
  "nok",
  "sek",
] as const;

export type ShopCurrency = (typeof SHOP_CURRENCIES)[number];

export const DEFAULT_SHOP_CURRENCY: ShopCurrency = "usd";

export function isShopCurrency(value: unknown): value is ShopCurrency {
  return typeof value === "string" && (SHOP_CURRENCIES as readonly string[]).includes(value);
}

/**
 * A stored currency narrowed to one we actually support. Mirrors
 * `toDiverLocale`: a row written before a currency was retired, or by some
 * future admin tool, reads as the default rather than throwing inside
 * `Intl.NumberFormat` on every screen that shows a price.
 *
 * Case-insensitive because Stripe's API spells it lowercase while ISO 4217
 * and `Intl` spell it upper — both reach the same stored value.
 */
export function toShopCurrency(value: string | null | undefined): ShopCurrency {
  if (typeof value !== "string") return DEFAULT_SHOP_CURRENCY;
  const normalized = value.toLowerCase();
  return isShopCurrency(normalized) ? normalized : DEFAULT_SHOP_CURRENCY;
}

/**
 * How many decimal places this currency's major unit has — 2 for USD, 0 for
 * JPY. Read from CLDR via `Intl` rather than a hand-kept table so a currency
 * added to `SHOP_CURRENCIES` needs no second edit here, with 2 as the fallback
 * for a runtime whose data doesn't know the code (`Intl` reports 2 for an
 * unknown currency, which is also the right guess).
 */
export function currencyFractionDigits(currency: string): number {
  const { maximumFractionDigits } = cachedFormatter("num", Intl.NumberFormat, "en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).resolvedOptions();
  // Typed optional by the TS lib even though every runtime we ship on reports
  // it; 2 is the documented fallback either way.
  // mutation-ok: Intl always reports a number here, so the fallback never runs and ?? and || agree
  return maximumFractionDigits ?? 2;
}

/** Minor units per major unit — 100 for USD, 1 for JPY. */
export function currencyMinorUnits(currency: string): number {
  return 10 ** currencyFractionDigits(currency);
}

/**
 * A stored minor-unit integer as a major-unit number, e.g. 13000 usd → 130,
 * 5000 jpy → 5000. Lossy by definition (it is a float), so use it for display
 * and for prefilling a form field — never to compute an amount that is then
 * charged. Money arithmetic stays in integer minor units.
 */
export function minorToMajor(minorUnits: number, currency: string): number {
  return minorUnits / currencyMinorUnits(currency);
}

export function minorToMajorText(minorUnits: number, currency: string): string {
  const major = minorToMajor(minorUnits, currency);
  return Number.isInteger(major) ? String(major) : major.toFixed(currencyFractionDigits(currency));
}

/**
 * A major-unit number a human typed as stored minor units, e.g. 130 usd →
 * 13000. Rounds, because `12.1 * 100` is `1209.9999...` in binary floating
 * point and a checkout must not be a cent short.
 */
export function majorToMinor(major: number, currency: string): number {
  return Math.round(major * currencyMinorUnits(currency));
}

/**
 * Roughly how many major units of a currency stand in for one US dollar,
 * rounded hard to an order of magnitude.
 *
 * **This is not an exchange rate and must never be used as one.** Nothing
 * charged, quoted, stored, or displayed is computed from it. Its only job is
 * to keep the tip and price sanity bounds meaningful in currencies whose major unit is
 * far smaller than a dollar: a flat 1–500 major-unit range would make the
 * smallest legal tip in Indonesia Rp 1 (a fraction of a cent) and the largest
 * Rp 500 (about three cents), refusing every real tip a diver would leave.
 * Being 30% stale changes nothing about a bound whose whole purpose is to
 * catch a typo two orders of magnitude out; a real FX source would be the
 * wrong dependency to take on for it.
 *
 * Currencies within ~2x of the dollar (usd, eur, gbp, cad, aud, nzd, sgd, chf)
 * are deliberately absent and take the default of 1.
 */
const APPROX_MAJOR_UNITS_PER_USD: Partial<Record<ShopCurrency, number>> = {
  brl: 5,
  dkk: 7,
  egp: 50,
  idr: 16_000,
  ils: 4,
  jpy: 150,
  mxn: 20,
  myr: 5,
  nok: 10,
  php: 55,
  sek: 10,
  thb: 35,
  zar: 18,
};

/** {@link APPROX_MAJOR_UNITS_PER_USD} for a currency, 1 when it is near the dollar. */
export function approxMajorUnitsPerUsd(currency: string): number {
  // mutation-ok: no entry in the table is 0, so ?? and || pick the same side
  return APPROX_MAJOR_UNITS_PER_USD[toShopCurrency(currency)] ?? 1;
}

/** The price ceiling's value, in US-dollar-sized major units. */
const MAX_PRICE_USD = 100_000;

/** The largest price an `integer` column takes, rounded down with room to sum a few seats. */
const MAX_PRICE_STORED = 1_000_000_000;

/**
 * The ceiling every price box and price validator enforces, in this
 * currency's stored minor units: $100,000 worth, scaled by
 * `approxMajorUnitsPerUsd` so it means the same *value* everywhere. A flat
 * count of minor units was $100,000 but only Rp 10,000,000 (about $615), which
 * refused an ordinary Bali liveaboard (evaluation 2026-12, money-ai-01).
 */
export function maxPriceMinor(currency: string): number {
  return Math.min(
    majorToMinor(MAX_PRICE_USD * approxMajorUnitsPerUsd(currency), currency),
    MAX_PRICE_STORED,
  );
}

/** `maxPriceMinor` as the largest number a price box may hold. */
export function maxPriceMajor(currency: string): number {
  return minorToMajor(maxPriceMinor(currency), currency);
}

/**
 * The narrow currency symbol alone — "$", "€", "¥" — for labelling a bare
 * number field where a full formatted amount would not fit. Falls back to the
 * uppercase code when the locale has no symbol for it, which is the honest
 * answer rather than a wrong glyph.
 */
export function currencySymbol(currency: string, locale = "en-US"): string {
  const code = currency.toUpperCase();
  return (
    cachedFormatter("num", Intl.NumberFormat, locale, {
      style: "currency",
      currency: code,
      currencyDisplay: "narrowSymbol",
    })
      // mutation-ok: the symbol part reads the same whatever number is formatted
      .formatToParts(0)
      // mutation-ok: Intl never gives an empty currency part, so ?? and || agree
      .find((part) => part.type === "currency")?.value ?? code
  );
}
