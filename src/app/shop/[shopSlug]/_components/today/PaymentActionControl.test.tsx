// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceResendState } from "@/app/actions/invoice-resend-types";
import { renderStaff } from "@/test/staff-intl";

vi.mock("@/app/actions/invoices", () => ({
  resendInvoiceAction: vi.fn(),
}));

import { resendInvoiceAction } from "@/app/actions/invoices";
import { PaymentActionControl } from "./PaymentActionControl";

const mockResend = vi.mocked(resendInvoiceAction);

afterEach(() => {
  cleanup();
  mockResend.mockReset();
});

function mockClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

describe("PaymentActionControl", () => {
  it("only offers to copy a link when the booking's invoice actually has one", () => {
    const { rerender } = renderStaff(
      <PaymentActionControl
        orderId="order-1"
        hostedInvoiceUrl="https://invoice.stripe.com/i/acct_1/in_1"
      />,
    );
    expect(screen.getByRole("button", { name: "Copy payment link" })).toBeInTheDocument();

    rerender(<PaymentActionControl orderId="order-1" hostedInvoiceUrl={null} />);
    expect(screen.queryByRole("button", { name: "Copy payment link" })).toBeNull();
    // Resend invoice stays available either way — a hosted link may not exist
    // yet even though the invoice itself does.
    expect(screen.getByRole("button", { name: "Resend invoice" })).toBeInTheDocument();
  });

  it("copies the diver's hosted payment link to the clipboard", async () => {
    const writeText = mockClipboard();
    renderStaff(
      <PaymentActionControl
        orderId="order-1"
        hostedInvoiceUrl="https://invoice.stripe.com/i/acct_1/in_1"
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy payment link" }));
    });

    expect(writeText).toHaveBeenCalledWith("https://invoice.stripe.com/i/acct_1/in_1");
    expect(screen.getByText("Link copied")).toBeInTheDocument();
  });

  it("resends the invoice in place and reports success", async () => {
    mockResend.mockResolvedValue({ status: "sent" } satisfies InvoiceResendState);
    renderStaff(<PaymentActionControl orderId="order-1" hostedInvoiceUrl={null} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resend invoice" }));
    });

    expect(mockResend).toHaveBeenCalledWith({ status: "idle" }, expect.any(FormData));
    expect(screen.getByRole("status")).toHaveTextContent("Invoice resent.");
  });

  it("surfaces a worded error — never a silent failure — when the resend can't go out", async () => {
    mockResend.mockResolvedValue({
      status: "error",
      reason: "failed",
    } satisfies InvoiceResendState);
    renderStaff(<PaymentActionControl orderId="order-1" hostedInvoiceUrl={null} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resend invoice" }));
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Still couldn’t resend it. Open the trip to check the order.",
    );
  });

  it("says an hour's limit was reached in the send limit's own words", async () => {
    mockResend.mockResolvedValue({
      status: "error",
      reason: "rate_limited",
    } satisfies InvoiceResendState);
    renderStaff(<PaymentActionControl orderId="order-1" hostedInvoiceUrl={null} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resend invoice" }));
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "You have sent a lot of invoices this hour. Nothing went out; try again in a little while.",
    );
  });

  it("tells staff payments aren't connected instead of pretending the resend worked", async () => {
    mockResend.mockResolvedValue({
      status: "error",
      reason: "not_configured",
    } satisfies InvoiceResendState);
    renderStaff(<PaymentActionControl orderId="order-1" hostedInvoiceUrl={null} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resend invoice" }));
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Payments aren’t connected for this shop yet.",
    );
  });
});
