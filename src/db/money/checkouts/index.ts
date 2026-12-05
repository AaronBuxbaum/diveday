/**
 * Booking checkouts — the door. Everything outside this folder imports
 * `@/db/money/checkouts`; the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `start.ts` | opening a hosted checkout for a party's seats |
 * | `reprice.ts` | whether a pending checkout still quotes the current charge, and retiring it when not |
 * | `reads.ts` | the latest checkout for a seat, its customer and payment intent |
 * | `settle.ts` | the session's outcome from Stripe: paid, failed, expired, refreshed |
 */

export {
  expirePendingCheckoutsForBooking,
  getLatestCheckoutForBooking,
  recordCheckoutPaymentIntent,
  recordCheckoutStripeCustomer,
  settledPartyPayment,
} from "./reads";
export { retirePendingCheckoutIfRepriced } from "./reprice";
export {
  lockSeatsInOrder,
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  markCheckoutPaymentFailedBySessionId,
  recheckCollectionReview,
  refreshCheckoutFromStripe,
} from "./settle";
export {
  type CheckoutPromo,
  type StartCheckoutInput,
  type StartCheckoutOutcome,
  startBookingCheckout,
} from "./start";
