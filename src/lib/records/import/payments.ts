import { currencyMinorUnits, isShopCurrency } from "@/lib/money/money";
import { POSTGRES_INTEGER_MAX } from "./fields";
import type { PreparedImportedPaymentHistory } from "./types";

/**
 * The narrow directions we can infer from a source's own transaction wording.
 * A cancellation, booking, or price alone is deliberately `unknown`: it may
 * be a reservation that never settled. A negative amount is a refund signal,
 * but we still preserve its source label and unverified marker everywhere.
 */
export function importedPaymentDirection(input: {
  directionLabel: string | null;
  statusLabel: string | null;
  amountLabel: string | null;
}): PreparedImportedPaymentHistory["direction"] {
  const directionLabel = input.directionLabel ?? "";
  // A dedicated direction column is the one place a source can plainly say
  // "payment" without also saying whether it succeeded. Treat that narrow
  // vocabulary as authoritative, but do not let a status such as "payment
  // failed" become money merely because it contains the word payment.
  if (/\b(refund(?:ed)?|reversal|reversed|chargeback|returned)\b/i.test(directionLabel)) {
    return "refund";
  }
  if (/\b(payment|charge(?:d)?|sale|purchase)\b/i.test(directionLabel)) {
    return "payment";
  }
  const labels = [input.statusLabel].filter((value): value is string => Boolean(value));
  if (
    labels.some((value) =>
      /\b(refund(?:ed)?|reversal|reversed|chargeback|returned)\b/i.test(value),
    ) ||
    (input.amountLabel && /^\s*(?:-|\()/.test(input.amountLabel))
  ) {
    return "refund";
  }
  if (labels.some((value) => /\b(paid|complete(?:d)?|captured|settled|succeeded)\b/i.test(value))) {
    return "payment";
  }
  return "unknown";
}

/**
 * Parse a source amount *only* when its currency is unambiguous enough to
 * name. The raw label stays on the record either way. A dollar glyph takes the
 * shop's configured dollar currency, because that is the only context we have
 * for an otherwise ambiguous `$`; a non-dollar shop does not get a guessed
 * currency. Currency codes and the non-dollar symbols below identify themselves
 * and can be stored even when they later remain outside this shop's aggregate.
 */
export function parseImportedMoney(
  amountLabel: string | null,
  currencyLabel: string | null,
  shopCurrency: string,
): { amountCents: number; currency: string } | null {
  if (!amountLabel) return null;
  const explicitCurrency = currencyLabel?.trim().toLowerCase();
  // The first three-letter word that is a currency: a leading "Paid" or "Pay" is not one.
  const codeInAmount = [...amountLabel.matchAll(/\b([a-z]{3})\b/gi)]
    .map((found) => found[1].toLowerCase())
    .find((word) => isShopCurrency(word));
  const dollarCurrencies = new Set(["usd", "cad", "aud", "nzd", "sgd"]);
  const prefixedDollar = amountLabel.match(/\b(us|ca|au|nz|sg)\$/i)?.[1]?.toLowerCase();
  const prefixedDollarCurrency =
    prefixedDollar === "us"
      ? "usd"
      : prefixedDollar === "ca"
        ? "cad"
        : prefixedDollar === "au"
          ? "aud"
          : prefixedDollar === "nz"
            ? "nzd"
            : prefixedDollar === "sg"
              ? "sgd"
              : null;
  const labelledCurrency =
    explicitCurrency && isShopCurrency(explicitCurrency) ? explicitCurrency : null;
  const codeCurrency = codeInAmount && isShopCurrency(codeInAmount) ? codeInAmount : null;
  const symbolCurrency = amountLabel.includes("€")
    ? "eur"
    : amountLabel.includes("£")
      ? "gbp"
      : amountLabel.includes("¥")
        ? "jpy"
        : null;
  const namedInAmount = prefixedDollarCurrency ?? codeCurrency ?? symbolCurrency;

  // A dedicated currency field is useful only when it agrees with the source
  // amount's own unambiguous notation. `EUR` beside `US$165` is not a value we
  // can responsibly add to a shop total; keep the raw label on the source row
  // but leave its numeric fields null. A bare dollar remains contextual, but
  // never gets to masquerade as a non-dollar currency.
  if (labelledCurrency && namedInAmount && labelledCurrency !== namedInAmount) return null;
  if (codeCurrency && symbolCurrency && codeCurrency !== symbolCurrency) return null;
  if (
    labelledCurrency &&
    amountLabel.includes("$") &&
    !prefixedDollarCurrency &&
    !dollarCurrencies.has(labelledCurrency)
  ) {
    return null;
  }

  const currency =
    labelledCurrency ??
    namedInAmount ??
    (amountLabel.includes("$") && dollarCurrencies.has(shopCurrency.toLowerCase())
      ? shopCurrency.toLowerCase()
      : null);
  if (!currency || !isShopCurrency(currency)) return null;

  let numeric = amountLabel
    .replace(/\b[a-z]{3}\b/gi, "")
    // A few exports write US$ / CA$ rather than a bare glyph. Currency still
    // comes from the glyph plus shop context above; this just leaves a number
    // for the conservative numeric parser rather than an unexplained "US".
    .replace(/\b(?:us|ca|au|nz|sg)\$/gi, "")
    .replace(/[€£¥$]/g, "")
    .replace(/\s/g, "");
  if (/^\(.*\)$/.test(numeric)) numeric = numeric.slice(1, -1);
  numeric = numeric.replace(/^[+-]/, "");
  if (!/^\d[\d.,]*$/.test(numeric)) return null;

  const fractionDigits = Math.round(Math.log10(currencyMinorUnits(currency)));
  const lastDot = numeric.lastIndexOf(".");
  const lastComma = numeric.lastIndexOf(",");
  const decimalAt =
    lastDot >= 0 && lastComma >= 0
      ? Math.max(lastDot, lastComma)
      : lastDot >= 0 && numeric.length - lastDot - 1 <= fractionDigits
        ? lastDot
        : lastComma >= 0 && numeric.length - lastComma - 1 <= fractionDigits
          ? lastComma
          : -1;
  const whole = (decimalAt >= 0 ? numeric.slice(0, decimalAt) : numeric).replace(/[.,]/g, "");
  const fraction = decimalAt >= 0 ? numeric.slice(decimalAt + 1).replace(/[.,]/g, "") : "";
  if (!whole || fraction.length > fractionDigits) return null;
  const minorText = `${whole}${fraction.padEnd(fractionDigits, "0")}`;
  const amountCents = Number(minorText);
  if (!Number.isSafeInteger(amountCents) || amountCents > POSTGRES_INTEGER_MAX) return null;
  return { amountCents, currency };
}

/** Stable source/content key for a re-imported payment/refund/receipt row. */
export function importedPaymentHistoryDedupeKey(entry: {
  occurredOn: string;
  direction: PreparedImportedPaymentHistory["direction"];
  title: string | null;
  statusLabel: string | null;
  amountLabel: string | null;
  paymentReference: string | null;
  receiptReference: string | null;
  receiptDocumentUrl: string | null;
  sourceReference: string | null;
  stripeReference: string | null;
}): string {
  const normalized = (value: string) => value.trim().toLowerCase();
  if (entry.stripeReference) return `stripe:${normalized(entry.stripeReference)}`;
  if (entry.paymentReference) return `payment:${normalized(entry.paymentReference)}`;
  if (entry.receiptReference) return `receipt:${normalized(entry.receiptReference)}`;
  if (entry.sourceReference) {
    return `source:${normalized(entry.sourceReference)}|${entry.direction}|${normalized(
      entry.amountLabel ?? "",
    )}`;
  }
  return `row:${entry.occurredOn}|${entry.direction}|${normalized(entry.title ?? "")}|${normalized(
    entry.statusLabel ?? "",
  )}|${normalized(entry.amountLabel ?? "")}|${normalized(entry.receiptDocumentUrl ?? "")}`;
}

/**
 * The key that makes re-importing a bookings export idempotent.
 *
 * The prior system's own booking/order id is the honest key when the file
 * carries one — it is stable across re-exports and distinguishes two genuinely
 * separate bookings made the same day. Without one there is nothing to be
 * certain with, so the row's own content becomes the key. That deliberately
 * collapses a diver's two identical same-day bookings (an AM and a PM two-tank
 * booked under one name, same price, no reference) into a single visit, which
 * is the safer of the two wrong answers: a re-import silently doubling a
 * diver's history is a number staff would read and believe, while one merged
 * duplicate is a visit that still happened on a day it still happened.
 * The importer says so in the row's preview note rather than leaving an owner
 * to discover it.
 */
export function priorVisitDedupeKey(visit: {
  visitedOn: string;
  title: string | null;
  amountLabel: string | null;
  sourceReference: string | null;
}): string {
  if (visit.sourceReference) return `ref:${visit.sourceReference.trim().toLowerCase()}`;
  const title = (visit.title ?? "").trim().toLowerCase();
  const amount = (visit.amountLabel ?? "").trim().toLowerCase();
  return `row:${visit.visitedOn}|${title}|${amount}`;
}
