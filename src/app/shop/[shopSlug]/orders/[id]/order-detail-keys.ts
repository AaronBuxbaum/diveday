import type { NoticeTone } from "@/components/ui/tone";
import type { RecordPaymentOnOrderOutcome } from "@/db/money/orders";
import type { Order, OrderLineItemKind, OrderStatus } from "@/db/schema";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { formatMoneyCents } from "@/lib/time/format";

/** The order detail page's words, by key: its status, its line kinds, its notices. */

/**
 * Keyed by the enum rather than by `string`, so a status added to the column
 * is a compile error here instead of a page rendering the raw value.
 *
 * It was `Record<string, …>` until `partly_refunded` arrived and this heading
 * read literally "partly_refunded" to the shop — the lookup falls
 * through to the enum value, which looks like data and reads like a bug. The
 * sibling map on the Orders index and `ORDER_STATUS_KEYS` in
 * `src/i18n/order-labels.ts` are the same shape for the same reason.
 */
export const STATUS_KEYS: Record<OrderStatus, StaffMessageKey> = {
  open: "orders.detail.status.open",
  paid: "orders.detail.status.paid",
  void: "orders.detail.status.void",
  uncollectible: "orders.detail.status.uncollectible",
  partly_refunded: "orders.detail.status.partlyRefunded",
  refunded: "orders.detail.status.refunded",
};

/** Keyed by the line-kind enum for the same reason: `e_learning_fee` once rendered raw. */
export const KIND_KEYS: Record<OrderLineItemKind, StaffMessageKey> = {
  trip_fee: "orders.detail.kind.trip_fee",
  course_fee: "orders.detail.kind.course_fee",
  e_learning_fee: "orders.detail.kind.e_learning_fee",
  rental: "orders.detail.kind.rental",
  nitrox: "orders.detail.kind.nitrox",
  deposit: "orders.detail.kind.deposit",
  dive_package: "orders.detail.kind.dive_package",
  pass_through_fee: "orders.detail.kind.pass_through_fee",
  merchandise: "orders.detail.kind.merchandise",
  other: "orders.detail.kind.other",
};

/**
 * A line's kind where the reader types it as a plain string (the dispute
 * sheet's read): its own word when the enum has it, "Other" when not, never
 * the raw value.
 */
export function lineKindKey(kind: string): StaffMessageKey {
  return Object.hasOwn(KIND_KEYS, kind) ? KIND_KEYS[kind as OrderLineItemKind] : KIND_KEYS.other;
}

// A notice query param maps to a message key, never to a sentence — the words
// come from the staff bundle at render time (docs ADR 20260730-staff-copy-localization).
export const NOTICES: Record<
  string,
  {
    tone: NoticeTone;
    key: StaffMessageKey;
  }
> = {
  "local-receipt-recorded": { tone: "success", key: "orders.localDue.receiptSaved" },
  "local-order-voided": { tone: "success", key: "orders.localDue.voided" },
  "local-order-invalid": { tone: "danger", key: "orders.localDue.invalid" },
  "purchase-refund-recorded": { tone: "success", key: "orders.purchase.refundRecorded" },
  "purchase-refund-invalid": { tone: "danger", key: "orders.purchase.refundInvalid" },
  refreshed: { tone: "success", key: "orders.detail.notice.refreshed" },
  "refresh-failed": { tone: "danger", key: "orders.detail.notice.refreshFailed" },
  voided: { tone: "success", key: "orders.detail.notice.voided" },
  "void-failed": { tone: "danger", key: "orders.detail.notice.voidFailed" },
  "void-not-authorized": { tone: "danger", key: "orders.detail.notice.voidNotAuthorized" },
  refunded: { tone: "success", key: "orders.detail.notice.refunded" },
  "partly-refunded": { tone: "success", key: "orders.detail.notice.partlyRefunded" },
  "refund-invalid-amount": { tone: "danger", key: "orders.detail.notice.refundInvalidAmount" },
  "refund-failed": { tone: "danger", key: "orders.detail.notice.refundFailed" },
  "refund-in-progress": { tone: "warning", key: "orders.detail.notice.refundInProgress" },
  "refund-needs-reconciliation": {
    tone: "warning",
    key: "orders.detail.notice.refundNeedsReconciliation",
  },
  "not-authorized": { tone: "danger", key: "orders.detail.notice.notAuthorized" },
  "dispute-not-authorized": { tone: "danger", key: "orders.detail.notice.disputeNotAuthorized" },
  "demo-disabled": { tone: "neutral", key: "orders.detail.notice.demoDisabled" },
  "payment-recorded": { tone: "success", key: "orders.detail.notice.paymentRecorded" },
  // A demo order has no Stripe invoice to stop, so its line says only what happened.
  "payment-recorded-demo": { tone: "success", key: "orders.detail.notice.paymentRecordedDemo" },
  "payment-stripe-refused": { tone: "warning", key: "orders.detail.notice.paymentStripeRefused" },
  "payment-record-failed": { tone: "danger", key: "orders.detail.notice.paymentRecordFailed" },
  // Another tap's claim is still with Stripe, or Stripe never answered this
  // one: either way the money may already be recorded, so not a failure.
  "payment-in-flight": { tone: "warning", key: "orders.detail.notice.paymentInFlight" },
  // An Undo the hold outran (dde-a F1). Worded from the
  // order itself (`undoTooLateText`), never from the URL.
  "payment-undo-too-late": { tone: "warning", key: "orders.detail.notice.undoTooLate" },
};

/**
 * "Too late to undo: $340.00 cash is recorded.": what the order now holds,
 * read off the order row, so the staffer who believed she took a payment back
 * reads what was recorded and how. An order the counter did not settle (the
 * diver paid online inside the hold) gets the plain sentence.
 */
export function undoTooLateText(
  t: StaffTranslator,
  order: Pick<Order, "status" | "collection" | "amountPaidCents" | "currency">,
  locale: string,
): string {
  if (order.status !== "paid") return t("orders.detail.notice.undoTooLate");
  const amount = formatMoneyCents(order.amountPaidCents, order.currency, locale);
  if (order.collection === "cash") return t("orders.detail.notice.undoTooLateCash", { amount });
  if (order.collection === "card_machine") {
    return t("orders.detail.notice.undoTooLateCardMachine", { amount });
  }
  return t("orders.detail.notice.undoTooLate");
}

/** The `?notice=` code a Record payment outcome redirects with. */
export function recordPaymentNotice(
  outcome: RecordPaymentOnOrderOutcome | null,
  { demo = false }: { demo?: boolean } = {},
):
  | "payment-recorded-demo"
  | "payment-recorded"
  | "payment-stripe-refused"
  | "payment-in-flight"
  | "payment-record-failed" {
  if (outcome?.ok) return demo ? "payment-recorded-demo" : "payment-recorded";
  switch (outcome?.reason) {
    case "stripe_refused":
      return "payment-stripe-refused";
    case "stripe_unknown":
    case "claim_held":
      return "payment-in-flight";
    default:
      return "payment-record-failed";
  }
}
