import type { BadgeTone } from "@/components/ui/badge";
import type { CertificationAgency } from "@/db/schema";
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

/** Every value resolves to a `StaffMessageKey`, not a rendered word — see `divers.shared.*`. */
export const AGENCY_KEYS: Record<CertificationAgency, StaffMessageKey> = {
  padi: "divers.shared.agencies.padi",
  ssi: "divers.shared.agencies.ssi",
  naui: "divers.shared.agencies.naui",
  sdi: "divers.shared.agencies.sdi",
  tdi: "divers.shared.agencies.tdi",
  cmas: "divers.shared.agencies.cmas",
  raid: "divers.shared.agencies.raid",
  gue: "divers.shared.agencies.gue",
  bsac: "divers.shared.agencies.bsac",
  nss_cds: "divers.shared.agencies.nss_cds",
  nacd: "divers.shared.agencies.nacd",
  iantd: "divers.shared.agencies.iantd",
  other: "divers.shared.agencies.other",
};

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

/**
 * The tone that word wears — read from the same row, in the same order, so the badge on a booking
 * can never be coloured by one record and labelled by the other.
 */
export function bookingMoneyStatusTone(money: ReturnType<typeof bookingMoney>): BadgeTone {
  if (money.order) return ORDER_STATUS_TABLE[money.order.order.status]?.tone ?? "neutral";
  if (money.payment) return PAYMENT_STATUS_TABLE[money.payment.payment.status]?.tone ?? "neutral";
  return "neutral";
}
