import { describe, expect, it } from "vitest";
import { type PaymentStatus, paymentStatus } from "@/db/schema";
import { PAYMENT_STATUS_TABLE, paymentStanding } from "./payment-status";

const MATRIX: Record<PaymentStatus, readonly [string, string, string, string, boolean]> = {
  unpaid: ["divers.shared.paymentStatus.unpaid", "warning", "open", "record", false],
  deposit_paid: ["divers.shared.paymentStatus.depositPaid", "primary", "open", "record", true],
  paid: ["divers.shared.paymentStatus.paid", "success", "paid", "record", true],
  waived: ["divers.shared.paymentStatus.waived", "neutral", "paid", "write_off", false],
  partly_refunded: [
    "divers.shared.paymentStatus.partlyRefunded",
    "warning",
    "refunded",
    "write_off",
    true,
  ],
  refunded: ["divers.shared.paymentStatus.refunded", "warning", "refunded", "write_off", false],
};

describe("PAYMENT_STATUS_TABLE", () => {
  it("has a row for every payment status, one for extras alone, and no other", () => {
    expect(Object.keys(PAYMENT_STATUS_TABLE).sort()).toEqual(
      [...paymentStatus.enumValues, "extras_paid"].sort(),
    );
  });

  it.each(paymentStatus.enumValues)(
    "%s answers the pinned label, tone, story, mark and money",
    (status) => {
      const row = PAYMENT_STATUS_TABLE[status];
      expect([row.labelKey, row.tone, row.storyState, row.handMark, row.holdsMoney]).toEqual(
        MATRIX[status],
      );
    },
  );

  it("never says a deposit was paid for a seat that paid only for extras", () => {
    const standing = paymentStanding("deposit_paid", true);
    expect(standing).toBe("extras_paid");
    expect(PAYMENT_STATUS_TABLE[standing].labelKey).toBe("divers.shared.paymentStatus.extrasPaid");
    expect(PAYMENT_STATUS_TABLE[standing].storyState).toBe("open");
    expect(PAYMENT_STATUS_TABLE[standing].holdsMoney).toBe(true);
    expect(paymentStanding("deposit_paid", false)).toBe("deposit_paid");
  });

  it.each(["unpaid", "paid", "waived", "partly_refunded", "refunded", null] as const)(
    "leaves %s as it is",
    (status) => {
      expect(paymentStanding(status, true)).toBe(status);
    },
  );
});
