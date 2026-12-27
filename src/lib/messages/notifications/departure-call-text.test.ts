import { describe, expect, it } from "vitest";
import {
  type DepartureCallTextInput,
  departureCallMoney,
  departureCallText,
} from "./departure-call-text";
import { smsPlainText, smsSegments } from "./sms";

const INPUT = {
  shopName: "Blue Mantis Divers",
  tripTitle: "Two-Tank Reef — Molasses",
  startsAt: new Date("2026-11-28T13:00:00Z"),
  timezone: "America/New_York",
  url: "https://diveday.example/s/blue-mantis/schedule",
};

/** The text as the transport sends it: folded to GSM-7 where the words allow. */
const sent = (
  call: Parameters<typeof departureCallText>[0],
  input: Partial<DepartureCallTextInput>,
) => smsPlainText(departureCallText(call, { ...INPUT, locale: "en-US", ...input }));
const segments = (body: string) => smsSegments(body).segments;

describe("departureCallText", () => {
  it("tells a cancelled diver what happened to their money, and links other days", () => {
    const refunded = sent("blowout", { money: "refunded" });
    expect(refunded).toBe(
      "Blue Mantis Divers: we canceled Two-Tank Reef - Molasses on Sat, Nov 28. Your refund is on its way. Other days: https://diveday.example/s/blue-mantis/schedule",
    );
    expect(sent("blowout", { money: "owed" })).toContain("We'll sort out your refund.");
    expect(sent("blowout", { locale: "es-ES", money: "returned" })).toContain(
      "Tu crédito ya esta de vuelta.",
    );
  });

  it("never promises money on a schedule link when nothing was paid", () => {
    const body = sent("blowout", {});
    expect(body).toBe(
      "Blue Mantis Divers: we canceled Two-Tank Reef - Molasses on Sat, Nov 28. Other days: https://diveday.example/s/blue-mantis/schedule",
    );
    expect(body).not.toMatch(/money|refund/i);
  });

  it("gives a hold its time, so a diver with two boats that day knows which", () => {
    expect(sent("conditionsHold", {})).toContain(
      "Sat, Nov 28, 8:00 AM EST is on a conditions hold",
    );
  });

  it("keeps a cancel in one GSM-7 part and a hold in two", () => {
    for (const money of ["refunded", "owed", "returned", "none"] as const) {
      expect(segments(sent("blowout", { money }))).toBe(1);
    }
    expect(segments(sent("conditionsHold", {}))).toBe(2);
  });

  it.each([
    [{ status: "refunded", amountCents: 100 }, "refunded"],
    [{ status: "already_refunded" }, "refunded"],
    [{ status: "in_progress" }, "refunded"],
    [{ status: "credit_returned" }, "returned"],
    [{ status: "dive_returned" }, "returned"],
    [{ status: "unpaid" }, "none"],
    [{ status: "not_owed" }, "none"],
    [{ status: "manual", reason: "not_stripe" }, "owed"],
    [{ status: "failed" }, "owed"],
    [{ status: "needs_reconciliation" }, "owed"],
    [{ status: "queued" }, "owed"],
  ] as const)("tells a diver whose refund was %o that their money is %s", (refund, money) => {
    expect(departureCallMoney(refund)).toBe(money);
  });
});
