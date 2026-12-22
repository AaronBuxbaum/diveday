// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import { type PaymentStatus, PaymentStatusControl } from "./PaymentStatusControl";

afterEach(cleanup);

function offered(status: PaymentStatus) {
  renderStaff(
    <PaymentStatusControl
      bookingId="booking-1"
      status={status}
      allowedStatuses={["unpaid", "deposit_paid", "paid", "waived", "refunded"]}
      action={vi.fn()}
      sourceNote={null}
      refundNote={null}
      mark={{ amountCents: null, currency: "usd", locale: "en-US" }}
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
