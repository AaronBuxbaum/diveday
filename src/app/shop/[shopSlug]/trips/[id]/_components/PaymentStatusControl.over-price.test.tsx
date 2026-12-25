// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { PaymentStatusControl } from "./PaymentStatusControl";

const staff = staffTranslator("en-US");

afterEach(cleanup);

function openPaidMark() {
  renderStaff(
    <PaymentStatusControl
      bookingId="booking-1"
      status="unpaid"
      allowedStatuses={["unpaid", "deposit_paid", "paid"]}
      action={vi.fn()}
      sourceNote={null}
      refundNote={null}
      mark={{ amountCents: 12_000, owedCents: 12_000, currency: "usd", locale: "en-US" }}
    />,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Payment status" }), {
    target: { value: "paid" },
  });
  return screen.getByRole("textbox", { name: staff("trips.roster.paymentAmountLabel") });
}

describe("the Paid mark over the seat's price", () => {
  it("names the difference beside the amount and still offers Update", () => {
    fireEvent.change(openPaidMark(), { target: { value: "130" } });

    expect(screen.getByTestId("payment-over-price")).toHaveTextContent(
      "$10.00 more than the seat’s price.",
    );
    expect(screen.getByRole("button", { name: staff("trips.roster.paymentUpdate") })).toBeEnabled();
  });

  it("says nothing at the price or under it", () => {
    const amount = openPaidMark();
    expect(screen.queryByTestId("payment-over-price")).toBeNull();
    fireEvent.change(amount, { target: { value: "80" } });
    expect(screen.queryByTestId("payment-over-price")).toBeNull();
  });
});
