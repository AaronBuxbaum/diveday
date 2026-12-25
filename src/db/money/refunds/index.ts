/**
 * Booking refunds: import `@/db/money/refunds` from outside; the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `cancellation.ts` | the refund a diver's cancellation owes, and parking a reversal Stripe made |
 * | `shop-cancellation.ts` | the refund owed when the shop cancels a seat or a departure |
 * | `seat-refund.ts`, `refund-claim.ts` | giving a seat's money back, one claimed Stripe charge at a time |
 * | `external.ts` | refunds made in Stripe's dashboard, recorded and applied |
 */

export {
  type CancellationRefundOutcome,
  refundBookingOnCancellation,
} from "./cancellation";
export { recordStripeChargeRefund } from "./external";
export { takeOffWhatCameBack } from "./repeated-refund";
export {
  queueBookingRefundOnShopCancellation,
  refundBookingOnShopCancellation,
  refundBookingsForShopCancelledTrip,
  type ShopCancellationRefundOutcome,
  shopCancellationPaymentStory,
} from "./shop-cancellation";
