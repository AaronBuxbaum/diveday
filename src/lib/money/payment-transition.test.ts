import { describe, expect, it } from "vitest";
import { handMarkRefusedOnCancelledSeat } from "./payment-transition";

describe("handMarkRefusedOnCancelledSeat", () => {
  it.each(["paid", "deposit_paid"] as const)("refuses %s on a cancelled seat", (next) => {
    expect(handMarkRefusedOnCancelledSeat("cancelled", next)).toBe(true);
  });

  it.each(["unpaid", "waived", "refunded", "partly_refunded"] as const)(
    "lets %s through on a cancelled seat",
    (next) => {
      expect(handMarkRefusedOnCancelledSeat("cancelled", next)).toBe(false);
    },
  );

  it.each(["confirmed", "waitlisted"] as const)("refuses nothing on a %s seat", (status) => {
    expect(handMarkRefusedOnCancelledSeat(status, "paid")).toBe(false);
  });
});
