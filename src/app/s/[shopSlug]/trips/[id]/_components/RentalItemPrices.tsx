"use client";

import type { DiverMessageKey } from "@/i18n/messages";
import type { RentableItemKind, RentalPricing } from "@/lib/gear/rentals";
import type { ShopCurrency } from "@/lib/money/money";
import { formatMoneyCents } from "@/lib/time/format";

export const RENTABLE_ITEM_HINT_KEYS: Partial<Record<RentableItemKind, DiverMessageKey>> = {
  bcd: "rental.jargonHints.bcd",
  regulator: "rental.jargonHints.regulator",
  drysuit: "rental.jargonHints.drysuit",
};

/**
 * The widest price among the items on offer, by length: the width every item's price keeps
 * (`ItemPrice`).
 */
export function widestItemPrice(
  offered: readonly { kind: RentableItemKind }[],
  pricing: RentalPricing,
  currency: ShopCurrency,
  locale: string,
): string {
  let widest = "";
  for (const { kind } of offered) {
    const cents = pricing.perItemCents[kind];
    if (cents === undefined) continue;
    const price = formatMoneyCents(cents, currency, locale);
    if (price.length > widest.length) widest = price;
  }
  return widest;
}

/** An item's price at the end of its pill, as wide as the widest price in the list. */
export function ItemPrice({ price, widest }: { price: string; widest: string }) {
  return (
    <span className="grid text-end text-muted tabular-nums">
      {price.length < widest.length ? (
        <span aria-hidden="true" className="invisible col-start-1 row-start-1">
          {widest}
        </span>
      ) : null}
      <span className="col-start-1 row-start-1">{price}</span>
    </span>
  );
}

/**
 * The quote figure, with the piece-by-piece price struck through whenever the shop's set price beat
 * it (H-20260724-initial-gear-policy-sizing/HD-9).
 */
export function RentalQuoteAmount({
  /** Already interpolated with the discounted price — the figure that applies. */
  totalLabel,
  /** Interpolated `rental.beforeDiscountLabel`, read only by assistive tech. */
  beforeDiscountLabel,
  /** The piece-by-piece figure, pre-formatted; omitted when no discount applied. */
  struckPrice,
}: {
  totalLabel: string;
  beforeDiscountLabel: string;
  struckPrice: string | null;
}) {
  return (
    <>
      {struckPrice ? (
        <s className="me-1.5 font-normal text-muted">
          <span className="sr-only">{beforeDiscountLabel} </span>
          {struckPrice}
        </s>
      ) : null}
      <span className="font-medium">{totalLabel}</span>
    </>
  );
}
