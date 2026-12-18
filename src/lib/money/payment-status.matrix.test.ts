import { describe, expect, it } from "vitest";
import { type PaymentStatus, paymentStatus } from "@/db/schema";
import { PAYMENT_STATUS_TABLE } from "./payment-status";

const MATRIX: Record<PaymentStatus, readonly [string, string, string, string]> = {
  unpaid: ["divers.shared.paymentStatus.unpaid", "warning", "open", "record"],
  deposit_paid: ["divers.shared.paymentStatus.depositPaid", "primary", "open", "record"],
  paid: ["divers.shared.paymentStatus.paid", "success", "paid", "record"],
  waived: ["divers.shared.paymentStatus.waived", "neutral", "paid", "write_off"],
  partly_refunded: [
    "divers.shared.paymentStatus.partlyRefunded",
    "warning",
    "refunded",
    "write_off",
  ],
  refunded: ["divers.shared.paymentStatus.refunded", "warning", "refunded", "write_off"],
};

describe("PAYMENT_STATUS_TABLE", () => {
  it("has a row for every payment status and no other", () => {
    expect(Object.keys(PAYMENT_STATUS_TABLE).sort()).toEqual([...paymentStatus.enumValues].sort());
  });

  it.each(paymentStatus.enumValues)(
    "%s answers the pinned label, tone, story and mark",
    (status) => {
      const row = PAYMENT_STATUS_TABLE[status];
      expect([row.labelKey, row.tone, row.storyState, row.handMark]).toEqual(MATRIX[status]);
    },
  );
});
