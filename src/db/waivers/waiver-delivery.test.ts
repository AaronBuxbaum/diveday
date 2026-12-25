import { describe, expect, it } from "vitest";
import { emailDelivery } from "./waiver-delivery";

describe("emailDelivery", () => {
  it("reads each outcome of a waiver email in the words a waiver send reports", () => {
    expect(emailDelivery({ status: "sent", providerMessageId: "em_1" })).toBe("sent");
    expect(emailDelivery({ status: "not_configured" })).toBe("unconfigured");
    expect(emailDelivery({ status: "failed", errorCode: "throttled" })).toBe("failed");
    expect(emailDelivery({ status: "failed", errorCode: "invalid_test_recipient" })).toBe(
      "test_recipient",
    );
  });

  it("reads a withheld email as one that did not go", () => {
    expect(emailDelivery({ status: "withheld", reason: "demo_shop" })).toBe("failed");
    expect(emailDelivery({ status: "withheld", reason: "rehearsal" })).toBe("failed");
  });
});
