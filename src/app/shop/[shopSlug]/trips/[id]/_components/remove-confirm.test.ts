import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { removeConfirm } from "./roster-seat";

const t = staffTranslator("en-US");
const card = {
  shopCurrency: "usd",
  paymentCurrency: "usd",
  onlineHeldCents: 24_000,
  balanceOwedCents: null,
  depositUnrecorded: false,
  seatPriceCents: null,
  mark: null,
};
const seat = {
  name: "Ana",
  paymentStatus: "paid" as const,
  provider: "stripe",
  paidByHandToo: false,
  turnedAway: false,
  mayRefund: true,
  facts: card,
  hasWindow: true,
  insideWindow: true,
  locale: "en-US",
};

describe("Remove's confirm says what happens to the money", () => {
  it("names the card refund inside the window", () => {
    expect(removeConfirm(t, seat).text).toBe("Removes Ana and refunds $240.00 to their card.");
  });

  it("asks whether to refund past the window", () => {
    expect(removeConfirm(t, { ...seat, insideWindow: false })).toEqual({
      text: "Removes Ana. It’s past the refund window.",
      choice: { refund: "Refund $240.00 to their card", keep: "Keep the payment" },
    });
  });

  it.each([
    ["may not refund", { mayRefund: false }],
    ["turned the diver away", { turnedAway: true }],
  ])("leaves it to Orders past the window for staff who %s", (_why, change) => {
    expect(removeConfirm(t, { ...seat, insideWindow: false, ...change })).toEqual({
      text: "Removes Ana, and $240.00 goes on Orders for an owner or manager to refund or keep.",
      choice: null,
    });
  });

  it("promises no card refund for a turned-away diver inside the window either", () => {
    expect(removeConfirm(t, { ...seat, turnedAway: true }).text).toContain("goes on Orders");
  });

  it.each(["dive_package", "trip_credit"])("never offers to refund a %s in money", (provider) => {
    expect(removeConfirm(t, { ...seat, insideWindow: false, provider }).choice).toBeNull();
  });

  it("puts counter money on Orders", () => {
    const counter = {
      ...card,
      onlineHeldCents: 0,
      mark: { amountCents: 9_000, currency: "usd", method: "cash" as const, recordedByName: null },
    };
    expect(removeConfirm(t, { ...seat, provider: "counter", facts: counter }).text).toBe(
      "Removes Ana. They paid $90.00 at the counter, so it goes on Orders for you to give back.",
    );
  });

  it("leaves a seat paid by card and by hand on Orders", () => {
    expect(removeConfirm(t, { ...seat, paidByHandToo: true }).text).toContain("goes on Orders");
  });

  it("asks only the question when nothing was paid", () => {
    expect(removeConfirm(t, { ...seat, paymentStatus: "unpaid" }).text).toBe(
      "Remove Ana from this trip?",
    );
  });

  it("speaks Spanish", () => {
    expect(removeConfirm(staffTranslator("es-ES"), { ...seat, locale: "es-ES" }).text).toContain(
      "a su tarjeta",
    );
  });
});
