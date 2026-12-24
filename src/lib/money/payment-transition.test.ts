import { describe, expect, it } from "vitest";
import { receiptRefusedOnCancelledSeat } from "./payment-transition";

describe("receiptRefusedOnCancelledSeat", () => {
  it.each(["paid", "deposit_paid"] as const)("refuses %s on a cancelled seat", (next) => {
    expect(receiptRefusedOnCancelledSeat("cancelled", next, "manual_mark")).toBe(true);
  });

  it.each([
    "manual_mark",
    "checkout_settled",
    "order_settled",
    "package_consumed",
    "trip_credit_redeemed",
  ] as const)("refuses a new receipt on a cancelled seat whoever writes it: %s", (operation) => {
    expect(receiptRefusedOnCancelledSeat("cancelled", "paid", operation)).toBe(true);
  });

  it("lets a failed Stripe refund put the money it still holds back on a cancelled seat", () => {
    expect(receiptRefusedOnCancelledSeat("cancelled", "paid", "refund_failed")).toBe(false);
    expect(receiptRefusedOnCancelledSeat("cancelled", "deposit_paid", "refund_failed")).toBe(false);
  });

  it("never lets a returned dive write paid on a cancelled seat", () => {
    expect(receiptRefusedOnCancelledSeat("cancelled", "paid", "package_released")).toBe(true);
  });

  it("lets a returned dive leave the money for gear on a cancelled seat", () => {
    expect(receiptRefusedOnCancelledSeat("cancelled", "deposit_paid", "package_released")).toBe(
      false,
    );
  });

  it.each(["unpaid", "waived", "refunded", "partly_refunded"] as const)(
    "lets %s through on a cancelled seat",
    (next) => {
      expect(receiptRefusedOnCancelledSeat("cancelled", next, "manual_mark")).toBe(false);
    },
  );

  it.each(["confirmed", "waitlisted"] as const)("refuses nothing on a %s seat", (status) => {
    expect(receiptRefusedOnCancelledSeat(status, "paid", "order_settled")).toBe(false);
  });
});
