import type { OrderStatus } from "@/db/schema";

/**
 * Every status transition an order may be written through, keyed by the
 * order's current status. A status is always allowed to repeat itself (an
 * idempotent no-op for a duplicate delivery of the same webhook event);
 * anything not listed here is refused rather than written: a replayed or
 * out-of-order `invoice.voided`/`invoice.paid` event must never flip a
 * `paid`/`refunded` order back. `uncollectible` is reachable only through
 * `refreshOrderStatus`'s direct Stripe read, and open can still resolve to
 * paid after being marked uncollectible.
 */
const INVOICE_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  open: ["open", "paid", "void", "uncollectible"],
  paid: ["paid", "partly_refunded", "refunded"],
  void: ["void"],
  uncollectible: ["uncollectible", "paid", "void"],
  partly_refunded: ["partly_refunded", "refunded"],
  refunded: ["refunded"],
};

export type OrderStatusDoor = "invoice" | "counter" | "refund_failed";

export function orderTransitionAllowed(
  from: OrderStatus,
  to: OrderStatus,
  door: OrderStatusDoor,
): boolean {
  if (door === "refund_failed") {
    return (
      (from === "refunded" || from === "partly_refunded") &&
      (to === "paid" || to === "partly_refunded")
    );
  }
  if (door === "counter" && from === "paid" && to === "void") return true;
  return INVOICE_TRANSITIONS[from].includes(to);
}
