import { describe, expect, it } from "vitest";
import {
  capturedPaymentStatuses,
  goesBackToCard,
  isCapturedPaymentStatus,
  paymentSourceLine,
} from "./payment-source";

describe("isCapturedPaymentStatus", () => {
  it("lists only statuses the payment column can hold", () => {
    expect(capturedPaymentStatuses).toEqual(["deposit_paid", "paid", "partly_refunded"]);
  });

  it("holds every state in which the shop is sitting on the diver's money", () => {
    expect(isCapturedPaymentStatus("paid")).toBe(true);
    expect(isCapturedPaymentStatus("deposit_paid")).toBe(true);
    // The one that was missed. A seat handed part of its money back is still
    // holding the rest, and four refund predicates read it as "never charged"
    expect(isCapturedPaymentStatus("partly_refunded")).toBe(true);
  });

  it("excludes a comped seat, which is owed nothing", () => {
    // The whole reason this is not `PAYMENT_CLEARED`: a waived diver may
    // board, and a refund path asking that set would offer to return money
    // that was never taken.
    expect(isCapturedPaymentStatus("waived")).toBe(false);
  });

  it("excludes the states holding nothing back", () => {
    expect(isCapturedPaymentStatus("unpaid")).toBe(false);
    expect(isCapturedPaymentStatus("refunded")).toBe(false);
    expect(isCapturedPaymentStatus(null)).toBe(false);
    expect(isCapturedPaymentStatus(undefined)).toBe(false);
  });
});

describe("paymentSourceLine", () => {
  it("names Stripe when a card was taken online", () => {
    expect(paymentSourceLine("paid", "stripe", false)).toBe("online");
    expect(paymentSourceLine("deposit_paid", "stripe", false)).toBe("online");
    // Still holding the rest, so how it was taken is exactly what a staffer
    // deciding whether to send the remainder back needs to know. Pinned here
    // as well as on the predicate, since this line is what the roster renders.
    expect(paymentSourceLine("partly_refunded", "stripe", false)).toBe("online");
    expect(paymentSourceLine("partly_refunded", null, false)).toBe("counter");
  });

  it("names a mixed online and external payment explicitly", () => {
    expect(paymentSourceLine("paid", "stripe", true)).toBe("mixed");
  });

  it("names the counter when staff marked it paid manually", () => {
    expect(paymentSourceLine("paid", null, false)).toBe("counter");
    expect(paymentSourceLine("deposit_paid", undefined, false)).toBe("counter");
  });

  it("names a prepaid package instead of calling it cash", () => {
    expect(paymentSourceLine("paid", "dive_package", false)).toBe("package");
  });

  it("calls out a waived charge", () => {
    expect(paymentSourceLine("waived", null, false)).toBe("waived");
  });

  it("adds no source line where the status already tells the story", () => {
    expect(paymentSourceLine("unpaid", null, false)).toBeNull();
    expect(paymentSourceLine("refunded", "stripe", false)).toBeNull();
    expect(paymentSourceLine(null, null, false)).toBeNull();
  });
});

it("distinguishes promotional credit and its current return from counter money", () => {
  expect(paymentSourceLine("paid", "trip_credit", false)).toBe("credit");
  expect(paymentSourceLine("unpaid", "trip_credit_returned", false)).toBe("credit_returned");
  expect(paymentSourceLine("refunded", "trip_credit_returned", false)).toBeNull();
});

describe("goesBackToCard", () => {
  const card = { provider: "stripe", alsoByHand: false, providerRef: "cs_1" };

  it("is true only for a Stripe charge with nothing taken by hand and a charge to name", () => {
    expect(goesBackToCard(card)).toBe(true);
    expect(goesBackToCard({ ...card, provider: null })).toBe(false);
    expect(goesBackToCard({ ...card, provider: "trip_credit" })).toBe(false);
    expect(goesBackToCard({ ...card, alsoByHand: true })).toBe(false);
    expect(goesBackToCard({ ...card, providerRef: null })).toBe(false);
  });
});
