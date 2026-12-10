import { describe, expect, it } from "vitest";
import { HAND_MARK_STATUSES, isHandMarkStatus } from "./payment-marks";

describe("isHandMarkStatus", () => {
  it.each(HAND_MARK_STATUSES)("accepts %s, a mark a person may set", (status) => {
    expect(isHandMarkStatus(status)).toBe(true);
  });

  it.each(["partly_refunded", "pending", "", "PAID"])("refuses %j", (status) => {
    expect(isHandMarkStatus(status)).toBe(false);
  });
});
