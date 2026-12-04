import { describe, expect, it } from "vitest";
import { owedCancellationRefundDetailText } from "./owed-cancellation-labels";
import { staffTranslator } from "./staff-messages";

const t = staffTranslator("en-US");
const base = { amount: "$240.00", tripTitle: "Molasses Reef", when: "Sun, Dec 20" };

describe("owedCancellationRefundDetailText", () => {
  it("names the trip's date as the trip's, and the money as owed back", () => {
    expect(
      owedCancellationRefundDetailText(t, { ...base, by: "diver", reason: "counter_payment" }),
    ).toBe("Canceled their seat on Molasses Reef (Sun, Dec 20). Owed $240.00 back.");
  });

  it("asks for a decision when nothing says the money is owed, and says the shop removed them", () => {
    expect(
      owedCancellationRefundDetailText(t, { ...base, by: "shop", reason: "turned_away" }),
    ).toBe("Removed from Molasses Reef (Sun, Dec 20). Decide: refund or keep $240.00.");
  });

  it("speaks of what they paid when no amount was recorded", () => {
    expect(
      owedCancellationRefundDetailText(t, {
        ...base,
        amount: null,
        by: "diver",
        reason: "no_policy",
      }),
    ).toBe(
      "Canceled their seat on Molasses Reef (Sun, Dec 20). Decide: refund or keep what they paid.",
    );
  });

  it("has Spanish", () => {
    expect(
      owedCancellationRefundDetailText(staffTranslator("es-ES"), {
        ...base,
        by: "diver",
        reason: "refund_failed",
      }),
    ).toBe("Canceló su plaza en Molasses Reef (Sun, Dec 20). Hay que devolverle $240.00.");
  });
});
