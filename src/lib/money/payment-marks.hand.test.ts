import { describe, expect, it } from "vitest";
import { HAND_MARK_STATUSES, isHandMarkStatus, owedBeforeHandMark } from "./payment-marks";

describe("isHandMarkStatus", () => {
  it.each(HAND_MARK_STATUSES)("accepts %s, a mark a person may set", (status) => {
    expect(isHandMarkStatus(status)).toBe(true);
  });

  it.each(["partly_refunded", "pending", "", "PAID"])("refuses %j", (status) => {
    expect(isHandMarkStatus(status)).toBe(false);
  });
});

describe("owedBeforeHandMark", () => {
  const facts = { balanceOwedCents: 9_000, seatPriceCents: 12_000 };

  it("asks a refunded seat for the whole seat again", () => {
    expect(owedBeforeHandMark("refunded", facts)).toBe(12_000);
  });

  it.each(["unpaid", "deposit_paid", "paid", null])("asks %s for its balance", (status) => {
    expect(owedBeforeHandMark(status, facts)).toBe(9_000);
  });

  it("knows nothing without facts", () => {
    expect(owedBeforeHandMark("refunded", null)).toBeNull();
  });
});
