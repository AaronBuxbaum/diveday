/** A promo code as both kinds store it. */
export type PromoCode = {
  id: string;
  code: string;
  discountPercent: number | null;
  discountAmountCents: number | null;
  stripePromotionCodeId: string | null;
};

/**
 * The code a diver typed, matched before any seat is committed, so a code that does not apply
 * fails the submit with a field error instead of silently dropping off on Stripe's page.
 *
 * One field takes two kinds of code (ADR 20260727-last-minute-fill-promos, ADR
 * 20260729-shop-promo-codes); the trip's own deal is the more specific match and is tried first,
 * and only one is ever applied because Stripe Checkout takes a single promotion code. Every
 * refusal is the same answer, so the field is no oracle for a shop's live codes.
 */
export async function resolveCode<T extends PromoCode, S extends PromoCode>(
  code: string,
  find: {
    tripPromo: (code: string) => Promise<T | null>;
    shopPromo: (code: string) => Promise<S | null>;
  },
): Promise<{ ok: true; tripPromo: T | null; shopPromo: S | null } | { ok: false }> {
  if (!code) return { ok: true, tripPromo: null, shopPromo: null };
  const tripPromo = await find.tripPromo(code);
  const shopPromo = tripPromo ? null : await find.shopPromo(code);
  if (!tripPromo && !shopPromo) return { ok: false };
  return { ok: true, tripPromo, shopPromo };
}

const snapshot = ({ id, code, discountPercent, discountAmountCents }: PromoCode) => ({
  id,
  code,
  discountPercent,
  discountAmountCents,
});

/** The matched code as the checkout takes it, with the discount the checkout row snapshots. */
export function checkoutPromo({
  tripPromo,
  shopPromo,
}: {
  tripPromo: PromoCode | null;
  shopPromo: PromoCode | null;
}) {
  return {
    promotionCode:
      tripPromo?.stripePromotionCodeId ?? shopPromo?.stripePromotionCodeId ?? undefined,
    tripPromo: tripPromo ? snapshot(tripPromo) : undefined,
    shopPromo: shopPromo ? snapshot(shopPromo) : undefined,
  };
}
