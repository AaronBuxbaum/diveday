import type { BookingCheckout, PaymentDispute, ShopStripeAccount, StripePayout } from "@/db/schema";

const OPENED_AT = new Date("2026-06-01T12:00:00Z");
const EXPIRES_AT = new Date("2026-06-02T12:00:00Z");
const COMPLETED_AT = new Date("2026-06-01T12:05:00Z");

export function aBookingCheckout(overrides: Partial<BookingCheckout> = {}): BookingCheckout {
  const status = overrides.status ?? "pending";
  return {
    id: "checkout-1",
    shopId: "shop-1",
    tripId: "trip-1",
    status,
    purpose: "fare",
    stripeAccountId: "acct_test1",
    stripeSessionId: "cs_test1",
    stripeCustomerId: null,
    checkoutUrl: null,
    customerEmail: null,
    abandonedRecoverySentAt: null,
    dealId: null,
    promoCode: null,
    appliedDiscountPercent: null,
    appliedDiscountCents: null,
    discountOffCents: null,
    currency: "usd",
    amountPerDiverCents: 18_000,
    totalCents: 18_000,
    passThroughCents: 0,
    taxEnabled: false,
    taxInclusive: false,
    taxCents: null,
    settledTotalCents: status === "completed" ? 18_000 : null,
    collectionNeedsReview: false,
    isDeposit: false,
    expiresAt: EXPIRES_AT,
    completedAt: status === "completed" ? COMPLETED_AT : null,
    asyncPaymentFailedAt: null,
    stripePaymentIntentId: null,
    refundedCents: 0,
    paidAfterCloseAt: null,
    paidAfterCloseCents: null,
    createdAt: OPENED_AT,
    ...overrides,
  };
}

export function aShopStripeAccount(overrides: Partial<ShopStripeAccount> = {}): ShopStripeAccount {
  return {
    shopId: "shop-1",
    stripeAccountId: "acct_test1",
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
    defaultCurrency: "usd",
    paymentsRestrictedAt: null,
    connectedAt: OPENED_AT,
    disconnectedAt: null,
    updatedAt: OPENED_AT,
    ...overrides,
  };
}

export function aStripePayout(overrides: Partial<StripePayout> = {}): StripePayout {
  return {
    id: "payout-1",
    shopId: "shop-1",
    stripeAccountId: "acct_test1",
    stripePayoutId: "po_test1",
    amountCents: 12_000,
    currency: "usd",
    status: "paid",
    arrivalDate: COMPLETED_AT,
    failureCode: null,
    coveredFrom: null,
    coveredTo: null,
    feeCents: null,
    lastEventAt: COMPLETED_AT,
    createdAt: COMPLETED_AT,
    updatedAt: COMPLETED_AT,
    deletedAt: null,
    ...overrides,
  };
}

export function aPaymentDispute(overrides: Partial<PaymentDispute> = {}): PaymentDispute {
  return {
    id: "dispute-1",
    shopId: "shop-1",
    stripeAccountId: "acct_test1",
    stripeDisputeId: "dp_test1",
    stripePaymentIntentId: "pi_test1",
    orderId: "order-1",
    checkoutId: null,
    amountCents: 18_000,
    currency: "usd",
    reason: "fraudulent",
    status: "needs_response",
    evidenceDueBy: null,
    openedAt: COMPLETED_AT,
    closedAt: null,
    reversedAt: null,
    lastEventAt: COMPLETED_AT,
    createdAt: COMPLETED_AT,
    updatedAt: COMPLETED_AT,
    ...overrides,
  };
}
