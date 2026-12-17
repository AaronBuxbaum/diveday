import { currencyFractionDigits, majorToMinor, maxPriceMinor } from "@/lib/money/money";

/** Major units in the box, minor units stored. Anything not a positive amount under the price ceiling is refused, never sent as a number nobody meant. */
export function parseCharterQuote(
  raw: string,
  currency: string,
): { ok: true; cents: number | null } | { ok: false } {
  const text = raw.trim();
  if (!text) return { ok: true, cents: null };
  const match = /^\d+(?:\.(\d+))?$/.exec(text);
  // More decimals than the currency has would round into a different figure.
  if (!match || (match[1]?.length ?? 0) > currencyFractionDigits(currency)) return { ok: false };
  const cents = majorToMinor(Number(text), currency);
  if (!Number.isInteger(cents) || cents <= 0 || cents > maxPriceMinor(currency))
    return { ok: false };
  return { ok: true, cents };
}
