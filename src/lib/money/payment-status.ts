import type { ToneName } from "@/components/ui/tone";
import type { PaymentStatus } from "@/db/schema";
import type { StaffMessageKey } from "@/i18n/staff-messages";

export type PaymentStanding = PaymentStatus | "extras_paid";

export function paymentStanding<Status extends PaymentStatus | null | undefined>(
  status: Status,
  paidOnlyExtras: boolean,
): Status | "extras_paid" {
  return status === "deposit_paid" && paidOnlyExtras ? "extras_paid" : status;
}

type PaymentStatusRow = {
  labelKey: StaffMessageKey;
  tone: ToneName;
  storyState: "open" | "paid" | "refunded";
  handMark: "record" | "write_off";
  holdsMoney: boolean;
};

export const PAYMENT_STATUS_TABLE = {
  unpaid: {
    labelKey: "divers.shared.paymentStatus.unpaid",
    tone: "warning",
    storyState: "open",
    handMark: "record",
    holdsMoney: false,
  },
  deposit_paid: {
    labelKey: "divers.shared.paymentStatus.depositPaid",
    tone: "primary",
    storyState: "open",
    handMark: "record",
    holdsMoney: true,
  },
  extras_paid: {
    labelKey: "divers.shared.paymentStatus.extrasPaid",
    tone: "warning",
    storyState: "open",
    handMark: "record",
    holdsMoney: true,
  },
  paid: {
    labelKey: "divers.shared.paymentStatus.paid",
    tone: "success",
    storyState: "paid",
    handMark: "record",
    holdsMoney: true,
  },
  waived: {
    labelKey: "divers.shared.paymentStatus.waived",
    tone: "neutral",
    storyState: "paid",
    handMark: "write_off",
    holdsMoney: false,
  },
  partly_refunded: {
    labelKey: "divers.shared.paymentStatus.partlyRefunded",
    tone: "warning",
    storyState: "refunded",
    handMark: "write_off",
    holdsMoney: true,
  },
  refunded: {
    labelKey: "divers.shared.paymentStatus.refunded",
    tone: "warning",
    storyState: "refunded",
    handMark: "write_off",
    holdsMoney: false,
  },
} as const satisfies Record<PaymentStanding, PaymentStatusRow>;
