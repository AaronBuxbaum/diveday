import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { getOrder, isVoidableCounterOrder } from "@/db/money/orders";
import { getOrderBookingContext } from "@/features/money/order-booking";
import { loadOrderHeader } from "@/features/money/order-header";
import { purchaseRefundHistory } from "@/features/money/recorded-purchases";
import { getSquareReceiptState } from "@/features/shop-setup/integrations";

export { pendingCounterPayment } from "@/db/money/counter-payment-hold";
export { isStaleCounterClaim } from "@/db/money/orders";

/**
 * The order page's question in one call: the order, what this person may do
 * to it, its header (rental ticket and disputes), and the departure a deposit
 * or trip fee was raised for. Null when the order is not this shop's.
 *
 * Refunds are owner/manager only (H-20260724-staff-role-reach); the dispute
 * sheet needs a seat to describe, so an order raised for none has no door to
 * it; and a counter collection is voidable by whoever manages orders.
 */
export async function getOrderDetailPage(
  db: AppDb,
  { shopId, orderId, personId }: { shopId: string; orderId: string; personId: string },
) {
  const order = await getOrder(db, shopId, orderId);
  if (!order) return null;
  const { bookingId } = order.order;
  const [refund, disputeSheet, voidCounter, header, booking, purchaseRefunds, manageOrders] =
    await Promise.all([
      canPerson(db, shopId, personId, "refund"),
      bookingId ? canPerson(db, shopId, personId, "exportDisputeSheet") : false,
      isVoidableCounterOrder(order.order) ? canPerson(db, shopId, personId, "refund") : false,
      loadOrderHeader(db, { shopId, orderId: order.order.id, personId }),
      bookingId ? getOrderBookingContext(db, shopId, bookingId) : null,
      order.order.counterReceipt ? purchaseRefundHistory(db, shopId, orderId) : [],
      canPerson(db, shopId, personId, "manageOrders"),
    ]);
  const squareReceipt = await getSquareReceiptState(db, shopId, orderId);
  const matchSquareReceipt =
    !order.order.stripeInvoiceId &&
    ["cash", "card_machine", "bank_transfer", "other"].includes(order.order.collection) &&
    ["paid", "partly_refunded", "refunded"].includes(order.order.status);
  return {
    order,
    squareReceipt,
    purchaseRefunds,
    can: {
      refund,
      disputeSheet,
      voidCounter,
      matchSquareReceipt,
      localManage: order.order.collection === "local_invoice" && manageOrders,
      voidInvoice: manageOrders,
    },
    header,
    booking,
  };
}
