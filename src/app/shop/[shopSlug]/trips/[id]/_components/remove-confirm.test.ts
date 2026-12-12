import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { removeConfirmText } from "./roster-seat";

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
  byCard: true,
  facts: card,
  hasWindow: true,
  insideWindow: true,
  locale: "en-US",
};

describe("Remove's confirm says what happens to the money", () => {
  it("names the card refund inside the window", () => {
    expect(removeConfirmText(t, seat)).toBe("Removes Ana and refunds $240.00 to their card.");
  });

  it("says nothing comes back past the window", () => {
    expect(removeConfirmText(t, { ...seat, insideWindow: false })).toBe(
      "Removes Ana. Past the refund window, nothing is refunded.",
    );
  });

  it("puts counter money on Orders", () => {
    const counter = {
      ...card,
      onlineHeldCents: 0,
      mark: { amountCents: 9_000, currency: "usd", method: "cash" as const, recordedByName: null },
    };
    expect(removeConfirmText(t, { ...seat, byCard: false, facts: counter })).toBe(
      "Removes Ana. They paid $90.00 at the counter, so it goes on Orders for you to give back.",
    );
  });

  it("asks only the question when nothing was paid", () => {
    expect(removeConfirmText(t, { ...seat, paymentStatus: "unpaid" as never })).toBe(
      "Remove Ana from this trip?",
    );
  });

  it("speaks Spanish", () => {
    expect(removeConfirmText(staffTranslator("es-ES"), { ...seat, locale: "es-ES" })).toContain(
      "a su tarjeta",
    );
  });
});
