import type { getShopById } from "@/db/shop-setup/shops";
import type { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import {
  bookingMoney,
  type CardAwaitingKind,
  cardAwaitingAnchor,
  cardsNeedingLookCount,
  type DiverProfile,
  unpaidBookingCount,
} from "@/features/people/diver-profile";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { ORDER_STATUS_TABLE } from "@/lib/money/order-status";
import { PAYMENT_STATUS_TABLE } from "@/lib/money/payment-status";

export type { CardAwaitingKind, DiverProfile };
export { bookingMoney, cardAwaitingAnchor, cardsNeedingLookCount, unpaidBookingCount };

export type Shop = NonNullable<Awaited<ReturnType<typeof getShopById>>>;
export type UpcomingTrip = Awaited<
  ReturnType<typeof pagedUpcomingTripsWithCounts>
>["trips"][number];

/**
 * The one status word a booking's money wears: the order's if an order exists
 * (it is the billing record of record), otherwise the booking's own payment
 * status, otherwise nothing has been raised at all.
 */
export function bookingMoneyStatusKey(
  money: ReturnType<typeof bookingMoney>,
): StaffMessageKey | null {
  if (money.order) return ORDER_STATUS_TABLE[money.order.order.status]?.labelKey ?? null;
  if (money.payment) return PAYMENT_STATUS_TABLE[money.payment.payment.status]?.labelKey ?? null;
  return null;
}
