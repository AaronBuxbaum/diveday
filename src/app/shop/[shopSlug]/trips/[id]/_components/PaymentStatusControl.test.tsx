// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { PaymentStatusControl } from "./PaymentStatusControl";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const MARK = { amountCents: 12_000, currency: "usd", locale: "en-US" };

/**
 * **The status select stands level with its Update button, in height and in
 * type.** The select was the stacked field's 44px at an appended 14px beside
 * an `sm` Update (44/14); once the appended size went (a control's type is
 * 16px at every size, K-45) it stood a 16px box beside a 14px label, which is
 * the mismatch `controlClass` names: `sm` never matches a control. Every text
 * control is 48px with 16px type, so the button beside it is `md`.
 */
describe("PaymentStatusControl control row", () => {
  it("draws the status select and its Update button at md", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Payment status" });
    expect(select).toHaveClass("min-h-12", "text-base");
    expect(select).not.toHaveClass("min-h-11");
    expect(select).not.toHaveClass("text-sm");
    const update = screen.getByRole("button", { name: staff("trips.roster.paymentUpdate") });
    expect(update).toHaveClass("min-h-12", "text-base");
    expect(update).not.toHaveClass("text-sm");
  });

  /**
   * **The picker and the button it submits wrap as one.** Label, select and
   * Update were three siblings of one wrapping row, so on a phone a short
   * label ("Payment: Unpaid") kept the select on the first line and sent
   * Update down alone, while a longer one dropped both — the select stood at
   * two different x's down the roster (K-363). Grouped, the pair moves
   * together and the label wraps above it.
   */
  it("keeps the status select and Update in one group of their own inside the row", () => {
    const { container } = renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    const form = container.querySelector("form");
    const select = screen.getByRole("combobox");
    const update = screen.getByRole("button", { name: staff("trips.roster.paymentUpdate") });
    const group = update.parentElement;
    expect(group).not.toBe(form);
    expect(group?.contains(select)).toBe(true);
    expect(group?.parentElement).toBe(form);
    expect(group).toHaveClass("flex", "items-center", "gap-2");
    // The label is the row's other item, outside the pair.
    expect(group?.contains(screen.getByText(/Payment:/))).toBe(false);
  });
});

describe("recording external refunds", () => {
  it("offers a return amount only for external money, even while online money is still held", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="b1"
        status="paid"
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        allowedStatuses={["paid", "refunded"]}
        mark={{ ...MARK, manualHeldCents: 7_000, handMarkRefused: true }}
      />,
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "refunded" } });
    expect(screen.getByRole("textbox", { name: /External amount returned now/ })).toHaveValue(
      "$70",
    );
    expect(screen.queryByTestId("payment-mark")).toBeNull();
  });
});

describe("a seat that paid only for extras", () => {
  it("says so, never that a deposit was paid, and still takes one", () => {
    const { container } = renderStaff(
      <PaymentStatusControl
        bookingId="b1"
        status="extras_paid"
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        mark={MARK}
      />,
    );
    expect(container.querySelector("form > span")).toHaveTextContent("Payment: Extras paid");
    const select = screen.getByRole("combobox");
    expect(select).toHaveValue("extras_paid");
    expect(select).not.toHaveAttribute("name");
    expect(screen.queryByTestId("payment-mark")).toBeNull();
    fireEvent.change(select, { target: { value: "deposit_paid" } });
    expect(select).toHaveAttribute("name", "status");
    expect(screen.getByTestId("payment-mark")).toBeInTheDocument();
  });
});

describe("PaymentStatusControl Paid mark", () => {
  it("asks how much and how the moment Paid is picked, opening on the seat's balance", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    expect(screen.queryByTestId("payment-mark")).toBeNull();

    fireEvent.change(screen.getByRole("combobox", { name: "Payment status" }), {
      target: { value: "paid" },
    });

    const mark = screen.getByTestId("payment-mark");
    expect(mark).toBeInTheDocument();
    // No method is picked for the staffer: one nobody chose would be recorded.
    for (const name of ["Cash", "Card", "Other"]) {
      expect(screen.getByRole("radio", { name })).not.toBeChecked();
      expect(screen.getByRole("radio", { name })).toBeRequired();
    }
    expect(mark.querySelector('input[name="amount"]')).toHaveValue("120");
  });

  it("reopens holding the status, amount and method of a mark the server refused", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={{ ...MARK, retry: { status: "deposit_paid", amountCents: 4_550, method: "card" } }}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Payment status" })).toHaveValue("deposit_paid");
    expect(screen.getByTestId("payment-mark").querySelector('input[name="amount"]')).toHaveValue(
      "45.5",
    );
    expect(screen.getByRole("radio", { name: "Card" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Cash" })).not.toBeChecked();
  });

  it("keeps the balance and an unpicked method when the refusal had neither", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={{ ...MARK, retry: { status: "paid", amountCents: null, method: null } }}
      />,
    );
    expect(screen.getByTestId("payment-mark").querySelector('input[name="amount"]')).toHaveValue(
      "120",
    );
    for (const name of ["Cash", "Card", "Other"]) {
      expect(screen.getByRole("radio", { name })).not.toBeChecked();
    }
  });

  it("asks nothing when the seat's own status is re-submitted, or a non-money status is picked", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="paid"
        allowedStatuses={["unpaid", "deposit_paid", "paid", "waived"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    expect(screen.queryByTestId("payment-mark")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Payment status" }), {
      target: { value: "waived" },
    });
    expect(screen.queryByTestId("payment-mark")).toBeNull();
  });
});

describe("PaymentStatusControl on a part-refunded seat", () => {
  it("shows the seat's own status selected, and posts no status for it", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="partly_refunded"
        allowedStatuses={["unpaid", "deposit_paid", "paid", "waived", "refunded"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Payment status" });
    expect(select.value).toBe("partly_refunded");
    expect(screen.getByRole("option", { name: "Partly refunded" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Refunded" })).toBeEnabled();
    const form = select.form;
    if (!form) throw new Error("select outside its form");
    expect(new FormData(form).has("status")).toBe(false);
  });
});

describe("PaymentStatusControl on a seat whose money came through DiveDay", () => {
  it("offers only the seat's own status, since a hand mark would lose the payment's pointer", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="paid"
        allowedStatuses={["unpaid", "deposit_paid", "paid", "waived", "refunded"]}
        action={vi.fn()}
        sourceNote="Paid online"
        refundNote={null}
        mark={{ ...MARK, handMarkRefused: true }}
      />,
    );
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Paid"]);
  });

  it("names the balance beside the amount on a deposit-paid seat", () => {
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="deposit_paid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={vi.fn()}
        sourceNote={null}
        refundNote={null}
        mark={{ ...MARK, amountCents: 7_000, balanceHint: "Balance owed: $70.00" }}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Payment status" }), {
      target: { value: "paid" },
    });
    expect(screen.getByTestId("payment-mark")).toHaveTextContent("Balance owed: $70.00");
  });
});

describe("submitting the payment mark", () => {
  it("posts the picked status with its seat and money, and says it at once", async () => {
    const posted: FormData[] = [];
    let finish = () => {};
    const action = (data: FormData) => {
      posted.push(data);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "deposit_paid", "paid"]}
        action={action}
        sourceNote={null}
        refundNote="Refund-eligible until Friday"
        packageNote="Has 4 unused package dives"
        mark={{ ...MARK, paymentEntryId: "entry-1" }}
      />,
    );
    expect(screen.getByText(/^Payment:/)).toHaveTextContent("Payment: Unpaid");
    expect(screen.queryByText(/Refund-eligible/)).toBeNull();
    expect(screen.getByTestId("payment-package-note")).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "Payment status" }), {
      target: { value: "paid" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Cash" }));
    fireEvent.click(screen.getByRole("button", { name: staff("trips.roster.paymentUpdate") }));

    expect(await screen.findByText(/Payment: Paid/)).toHaveTextContent(
      "Payment: Paid · Refund-eligible until Friday",
    );
    expect(screen.queryByTestId("payment-package-note")).toBeNull();
    expect(posted).toHaveLength(1);
    expect(Object.fromEntries(posted[0] ?? new FormData())).toMatchObject({
      bookingId: "booking-1",
      paymentEntryId: "entry-1",
      status: "paid",
      method: "cash",
    });
    await act(async () => finish());
    expect(screen.getByText(/^Payment:/)).toHaveTextContent("Payment: Unpaid");
  });
});

describe("PaymentStatusControl after Update", () => {
  it("still holds the picked status when the seat did not change, and sends it again", async () => {
    const sent: (FormDataEntryValue | null)[] = [];
    renderStaff(
      <PaymentStatusControl
        bookingId="booking-1"
        status="unpaid"
        allowedStatuses={["unpaid", "waived"]}
        action={(form) => {
          sent.push(form.get("status"));
        }}
        sourceNote={null}
        refundNote={null}
        mark={MARK}
      />,
    );
    const update = screen.getByRole("button", { name: staff("trips.roster.paymentUpdate") });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "waived" } });
    await act(async () => fireEvent.click(update));
    expect(screen.getByRole("combobox")).toHaveValue("waived");
    await act(async () => fireEvent.click(update));
    expect(sent).toEqual(["waived", "waived"]);
  });
});
