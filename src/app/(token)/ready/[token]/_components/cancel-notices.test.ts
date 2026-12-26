import { describe, expect, it } from "vitest";
import { verifiedCancelNotice } from "./cancel-notices";

describe("what a cancelled seat's page says about money", () => {
  it.each([
    ["deposit_paid", "ready.refundManual"],
    ["paid", "ready.refundManual"],
    ["partly_refunded", "ready.refundManual"],
    ["refunded", "ready.refundIssued"],
    ["unpaid", null],
    ["waived", null],
    [null, null],
    [undefined, null],
  ] as const)("a %s seat reads %s", (status, notice) => {
    expect(verifiedCancelNotice(status)).toBe(notice);
  });
});
