import { getTripRequirements } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import type { ShopStripeAccount } from "@/db/schema";
import { publicAppUrl } from "@/lib/messages/notifications";
import { parsePassThroughFee } from "@/lib/money/pass-through-fee";
import { isDemoTestModeAccount } from "@/lib/money/payments/stripe-keys";
import { type CoursePricing, perDiverBookingPriceCents } from "@/lib/training/courses";

/**
 * **Whether a booking on this trip pays at checkout**: priced, the shop's Stripe account can charge,
 * and return links have an origin. The demo's test account also needs the trip to require payment (ADR 20261009-demo-test-mode-payments).
 */
export async function payAtBookingFor(
  db: DbExecutor,
  input: {
    shop: { id: string; passThroughFee: unknown };
    trip: { id: string; priceCents: number | null; course: CoursePricing | null } | null;
  },
): Promise<{ stripeAccount: ShopStripeAccount | null; payAtBooking: boolean }> {
  if (!input.trip) return { stripeAccount: null, payAtBooking: false };
  const perDiver = perDiverBookingPriceCents(input.trip, input.trip.course);
  const payable =
    perDiver === null
      ? null
      : perDiver + (parsePassThroughFee(input.shop.passThroughFee)?.amountCents ?? 0);
  const stripeAccount = payable ? await getShopStripeAccount(db, input.shop.id) : null;
  const canPay = Boolean(payable && canAcceptPayments(stripeAccount) && publicAppUrl());
  if (!canPay || !isDemoTestModeAccount(stripeAccount?.stripeAccountId)) {
    return { stripeAccount, payAtBooking: canPay };
  }
  const requirements = await getTripRequirements(db, input.shop.id, input.trip.id);
  return { stripeAccount, payAtBooking: requirements?.requiresPayment ?? false };
}
