import type { Booking, BookingPayment, Order, Trip } from "@/db/schema";
import type { DiverProfile } from "@/features/people/diver-profile";
import { aBooking } from "@/test/roster";
import { aTripRow } from "@/test/trip";

type ProfileOrder = DiverProfile["orders"][number];
type ProfileBookingPayment = DiverProfile["bookingPayments"][number];

const MADE_AT = new Date("2026-06-01T12:00:00Z");
const PAID_AT = new Date("2026-06-02T12:00:00Z");
const REFUNDED_AT = new Date("2026-06-03T12:00:00Z");

function heldAndRefunded(status: Order["status"], totalCents: number) {
  if (status === "paid") return { amountPaidCents: totalCents, refundedCents: 0 };
  if (status === "refunded") return { amountPaidCents: 0, refundedCents: totalCents };
  if (status === "partly_refunded") {
    const refundedCents = Math.floor(totalCents / 2);
    return { amountPaidCents: totalCents - refundedCents, refundedCents };
  }
  return { amountPaidCents: 0, refundedCents: 0 };
}

export function anOrder(overrides: Partial<Order> = {}): Order {
  const status = overrides.status ?? "open";
  const totalCents = overrides.totalCents ?? 9_500;
  const paid = status === "paid" || status === "partly_refunded" || status === "refunded";
  const refunded = status === "partly_refunded" || status === "refunded";
  return {
    id: "order-1",
    shopId: "shop-1",
    bookingId: null,
    personId: "person-1",
    createdByPersonId: "staff-1",
    status,
    source: "staff",
    currency: "usd",
    totalCents,
    passThroughCents: 0,
    taxCents: 0,
    taxInclusive: false,
    tipCents: 0,
    counterReceipt: null,
    ...heldAndRefunded(status, totalCents),
    description: null,
    collection: "stripe_invoice",
    stripeAccountId: "acct_test1",
    stripeCustomerId: "cus_test1",
    stripeInvoiceId: "in_test1",
    stripePaymentIntentId: paid ? "pi_test1" : null,
    hostedInvoiceUrl: null,
    invoicePdfUrl: null,
    finalizedAt: MADE_AT,
    paidAt: paid ? PAID_AT : null,
    voidedAt: status === "void" ? PAID_AT : null,
    refundedAt: refunded ? REFUNDED_AT : null,
    counterClaimedAt: null,
    roomNumber: null,
    roomHotel: null,
    autoVoidFailedAt: null,
    autoVoidFailures: 0,
    createdAt: MADE_AT,
    updatedAt: MADE_AT,
    ...overrides,
  };
}

export function aCounterPaidOrder(overrides: Partial<Order> = {}): Order {
  return anOrder({
    status: "paid",
    collection: "cash",
    stripePaymentIntentId: null,
    ...overrides,
  });
}

export type ProfileOrderOverrides = { order?: Partial<Order>; trip?: Partial<Trip> | null };

export function aProfileOrder(overrides: ProfileOrderOverrides = {}): ProfileOrder {
  const order = anOrder(overrides.order);
  const trip =
    overrides.trip === null || (overrides.trip === undefined && order.bookingId === null)
      ? null
      : aTripRow(overrides.trip);
  return { order, trip };
}

export function aBookingPayment(overrides: Partial<BookingPayment> = {}): BookingPayment {
  const status = overrides.status ?? "unpaid";
  const markTookMoney = status === "paid" || status === "deposit_paid";
  return {
    id: "payment-1",
    shopId: "shop-1",
    bookingId: "booking-1",
    status,
    amountCents: null,
    currency: "usd",
    provider: null,
    providerRef: null,
    note: null,
    method: markTookMoney ? "cash" : null,
    recordedByPersonId: markTookMoney ? "staff-1" : null,
    updatedAt: MADE_AT,
    handHeldCents: 0,
    alsoByHand: false,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export type ProfileBookingPaymentOverrides = {
  booking?: Partial<Booking>;
  payment?: Partial<BookingPayment>;
  trip?: Partial<Trip>;
};

export function aProfileBookingPayment(
  overrides: ProfileBookingPaymentOverrides = {},
): ProfileBookingPayment {
  const booking = aBooking(overrides.booking);
  return {
    booking,
    payment: aBookingPayment({
      shopId: booking.shopId,
      bookingId: booking.id,
      ...overrides.payment,
    }),
    trip: aTripRow({ id: booking.tripId, ...overrides.trip }),
  };
}
