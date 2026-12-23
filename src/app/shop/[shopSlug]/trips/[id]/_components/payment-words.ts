import type { ManualPaymentMethodCode } from "@/lib/money/payment-marks";
import type { PaymentStanding } from "@/lib/money/payment-status";

/** A plain module: the server-rendered party payment reads these, so they cannot live in a client one. */
/** Each status's name, in the order the select lists them: money states read low-to-high. */
export const PAYMENT_STATUS_WORDS = {
  unpaid: "trips.roster.paymentUnpaid",
  extras_paid: "trips.roster.paymentExtrasPaid",
  deposit_paid: "trips.roster.paymentDepositPaid",
  paid: "trips.roster.paymentPaid",
  waived: "trips.roster.paymentWaived",
  partly_refunded: "trips.roster.paymentPartlyRefunded",
  refunded: "trips.roster.paymentRefunded",
} as const satisfies Record<PaymentStanding, string>;

export const PAYMENT_METHOD_WORDS = {
  cash: "trips.roster.paymentMethodCash",
  card: "trips.roster.paymentMethodCard",
  other: "trips.roster.paymentMethodOther",
} as const satisfies Record<ManualPaymentMethodCode, string>;
