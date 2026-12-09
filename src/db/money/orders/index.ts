/**
 * Orders — the door. Everything outside this folder imports `@/db/money/orders`;
 * the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `create.ts` | a staff order's line items and its Stripe invoice |
 * | `counter.ts` | counter sales: record, take payment, void |
 * | `packages.ts` | a diver buying a dive package |
 * | `customers.ts` | the people an order can be for, and a booking's open orders |
 * | `list.ts` | the shop's order list, counts and one order |
 * | `ledger.ts` | the money page's day-by-day ledger |
 * | `settle.ts` | status transitions from Stripe: paid, refunded, voided, refreshed |
 * | `refund.ts` | staff refunds of an order |
 */

export {
  type CounterCollection,
  isStaleCounterClaim,
  isVoidableCounterOrder,
  type NewCounterOrderInput,
  type OpenOrderCollection,
  type RecordCounterOrderOutcome,
  type RecordDemoPaymentOutcome,
  type RecordPaymentOnOrderOutcome,
  ROOM_HOTEL_MAX,
  ROOM_NUMBER_MAX,
  type RoomCharge,
  recordCounterOrder,
  recordDemoPaymentOnOpenOrder,
  recordPaymentOnOpenOrder,
  type VoidCounterOrderOutcome,
  voidCounterOrder,
  voidPaidCounterOrder,
} from "./counter";
export {
  type CreateOrderOutcome,
  createOrder,
  MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR,
  maxLineItemUnitAmountCents,
  type NewOrderInput,
  type NewOrderLineItem,
  stripeInvoiceOf,
} from "./create";
export {
  getBookingContext,
  getOrderableCustomer,
  type OrderableCustomer,
  openOrdersForBookings,
  searchOrderableCustomers,
} from "./customers";
export { type LedgerRow, type OrdersDayGroup, pagedOrdersByDay } from "./ledger";
export {
  countOpenOrdersBySeat,
  countOpenTripOrders,
  countShopOrders,
  countTripOrders,
  getOrder,
  listOrdersForPerson,
  listShopOrders,
  ORDER_DEFAULT_RANGE_DAYS,
  ORDER_PAGE_SIZE,
  type ShopOrderFilter,
  type ShopOrderListRow,
  shopOrderWhere,
} from "./list";
export { createDiverPackageOrder, type DiverPackageOrderOutcome } from "./packages";
export { type RefundOrderOutcome, refundOrder } from "./refund";
export {
  applyInvoicePaid,
  applyStripeRefundedTotalToOrder,
  type ExternalOrderRefundOutcome,
  type InvoicePaidOutcome,
  markOrderVoidedByInvoiceId,
  type ResendInvoiceOutcome,
  recordOrderPaymentIntent,
  refreshOrderStatus,
  resendOrderInvoice,
  voidOrder,
} from "./settle";
