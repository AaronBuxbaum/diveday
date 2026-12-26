import { describe, expect, it } from "vitest";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { textsFor } from "@/db/messages/text-door";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { canTextNumber, emailDelivery } from "./waiver-delivery";

const ctx = fileScopedShopContext({ realShop: true });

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

describe("canTextNumber", () => {
  it("is a real number the STOP list does not hold", async () => {
    const { db, shop } = ctx;
    const phone = "+13055550188";
    const providers = { sms: textsFor(db, shop.id, fakeSms().provider) };
    expect(await canTextNumber(db, shop.id, null, providers)).toBe(false);
    expect(await canTextNumber(db, shop.id, phone, providers)).toBe(true);
    await recordSmsKeyword(db, { phone, optedOut: true, keywordAt: nowDate() });
    expect(await canTextNumber(db, shop.id, phone, providers)).toBe(false);
  });
});
