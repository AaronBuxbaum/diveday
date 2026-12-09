import type { DbExecutor } from "@/db/client";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import type { ShopStripeAccount } from "@/db/schema";
import { publicAppUrl } from "@/lib/messages/notifications";
import { parsePassThroughFee } from "@/lib/money/pass-through-fee";
import { type CoursePricing, perDiverBookingPriceCents } from "@/lib/training/courses";

/**
 * **Whether a booking on this trip pays at checkout** (diver-public-16): the
 * trip carries a price (the pass-through fee added), the shop's own Stripe
 * account can take a charge, and a canonical origin exists for the return
 * links. Otherwise the flow is book now, pay at the shop.
 *
 * One rule for the page and for `bookSpot`: the gear boxes render only under
 * it, and the action reads them only under it, so two copies that drifted
 * would zero out a diver's chosen fit.
 */
export async function payAtBookingFor(
  db: DbExecutor,
  input: {
    shop: { id: string; passThroughFee: unknown };
    trip: { priceCents: number | null; course: CoursePricing | null } | null;
  },
): Promise<{ stripeAccount: ShopStripeAccount | null; payAtBooking: boolean }> {
  if (!input.trip) return { stripeAccount: null, payAtBooking: false };
  const perDiver = perDiverBookingPriceCents(input.trip, input.trip.course);
  const payable =
    perDiver === null
      ? null
      : perDiver + (parsePassThroughFee(input.shop.passThroughFee)?.amountCents ?? 0);
  const stripeAccount = payable ? await getShopStripeAccount(db, input.shop.id) : null;
  return {
    stripeAccount,
    payAtBooking: Boolean(payable && canAcceptPayments(stripeAccount) && publicAppUrl()),
  };
}
