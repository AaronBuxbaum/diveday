// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PaymentStatus, PaymentStatusControl } from "./PaymentStatusControl";

afterEach(cleanup);

const COPY = {
  prefix: "Payment:",
  label: "Payment status",
  statuses: {
    unpaid: "Unpaid",
    deposit_paid: "Deposit paid",
    paid: "Paid",
    partly_refunded: "Partly refunded",
    waived: "Waived",
    refunded: "Refunded",
  },
  update: "Update",
  updating: "Updating…",
  amountLabel: "Amount taken",
  refundAmountLabel: "External amount returned now",
  refundHint: "Record money already returned",
  methodLabel: "Paid by",
  methods: { cash: "Cash", card: "Card", other: "Other" },
  overPrice: "{amount} more than the seat’s price.",
  forgiving: { typedAs: "Typed as {raw}" },
};

function offered(status: PaymentStatus) {
  render(
    <PaymentStatusControl
      bookingId="booking-1"
      status={status}
      allowedStatuses={["unpaid", "deposit_paid", "paid", "waived", "refunded"]}
      action={vi.fn()}
      sourceNote={null}
      refundNote={null}
      mark={{ amountCents: null, currency: "usd", locale: "en-US" }}
      copy={COPY}
    />,
  );
  return screen.getAllByRole("option").map((option) => option.textContent);
}

describe("PaymentStatusControl offers only moves forward", () => {
  it("offers a refunded seat new money, never a return to unpaid", () => {
    expect(offered("refunded")).toEqual(["Deposit paid", "Paid", "Waived", "Refunded"]);
  });

  it("offers a waived seat only a refund", () => {
    expect(offered("waived")).toEqual(["Waived", "Refunded"]);
  });
});
