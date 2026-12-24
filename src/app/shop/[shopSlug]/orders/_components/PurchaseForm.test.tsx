// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { recordPurchaseAction } from "../purchase-actions";
import { PurchaseForm } from "./PurchaseForm";

const staff = staffTranslator("en-US");

vi.mock("../purchase-actions", () => ({ recordPurchaseAction: vi.fn() }));
vi.mock("../customer-search-actions", () => ({
  searchOrderCustomersAction: vi.fn(async () => ({
    customers: [{ id: "diver", fullName: "Diver", email: null }],
    more: false,
  })),
}));
afterEach(cleanup);
function setup(canCreateDue = true) {
  renderStaff(
    <PurchaseForm
      attemptId="attempt"
      currency="usd"
      locale="en-US"
      step="0.01"
      customer={null}
      canCreateDue={canCreateDue}
    />,
  );
}
it("distinguishes missing amounts from zero and requires a named diver only for due", async () => {
  setup();
  expect(screen.getByText(staff("orders.purchase.totalInvalid"))).toBeVisible();
  fireEvent.change(screen.getByLabelText("Unit price (USD)"), { target: { value: "0" } });
  expect(screen.queryByText(staff("orders.purchase.totalInvalid"))).not.toBeInTheDocument();
  expect(screen.getByText("$0.00")).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: staff("orders.localDue.open") }));
  expect(screen.getByRole("button", { name: staff("orders.localDue.submit") })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Unit price (USD)"), { target: { value: "12" } });
  fireEvent.change(screen.getByLabelText(staff("orders.new.customerLabel")), {
    target: { value: "Div" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Diver" }));
  expect(screen.getByRole("button", { name: staff("orders.localDue.submit") })).toBeEnabled();
});
it("preserves cart and receipt drafts across modes and moves focus when adding/removing", async () => {
  setup();
  fireEvent.change(screen.getByLabelText("Item", { selector: "input" }), {
    target: { value: "Mask" },
  });
  fireEvent.change(screen.getByLabelText(/External receipt or reference/), {
    target: { value: "Terminal 42" },
  });
  fireEvent.click(screen.getByRole("radio", { name: staff("orders.localDue.open") }));
  expect(screen.getByDisplayValue("Mask")).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: staff("orders.purchase.received") }));
  expect(screen.getByDisplayValue("Terminal 42")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: staff("orders.new.addItem") }));
  const items = screen.getAllByLabelText("Item", { selector: "input" });
  await waitFor(() => expect(items[1]).toHaveFocus());
  fireEvent.click(screen.getAllByRole("button", { name: staff("orders.new.removeItem") })[1]);
  await waitFor(() => expect(items[0]).toHaveFocus());
});
it("keeps paid walk-ins available without offering billing permission", () => {
  setup(false);
  expect(
    screen.queryByRole("radio", { name: staff("orders.localDue.open") }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText(staff("orders.new.customerLabel"))).toHaveAttribute(
    "placeholder",
    "Walk-in, or search name, email, or phone",
  );
  expect(document.querySelector('input[name="personId"]')).toHaveValue("walk-in");
});

it("labels an unpaid total as due and retains the received label when switching back", () => {
  setup();
  fireEvent.change(screen.getByLabelText("Unit price (USD)"), { target: { value: "25" } });
  expect(screen.getByText("Total received:")).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: staff("orders.localDue.open") }));
  expect(screen.getByText("Total due:")).toBeVisible();
  expect(screen.queryByText("Total received:")).not.toBeInTheDocument();
  expect(screen.getByText("$25.00")).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: staff("orders.purchase.received") }));
  expect(screen.getByText("Total received:")).toBeVisible();
  expect(screen.getByText("$25.00")).toBeVisible();
});

it("keeps the receipt that was typed when the purchase is refused", async () => {
  vi.mocked(recordPurchaseAction).mockResolvedValue({ error: "invalid" });
  setup();
  const type = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.change(screen.getByLabelText("Item", { selector: "input" }), {
    target: { value: "Mask" },
  });
  type("Unit price (USD)", "12");
  type(/External receipt or reference/, "Terminal 42");
  type(/Included tip/, "3");
  fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: "bank_transfer" } });
  fireEvent.click(screen.getByRole("button", { name: staff("orders.purchase.submit") }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
  expect(screen.getByLabelText(/External receipt or reference/)).toHaveValue("Terminal 42");
  expect(screen.getByLabelText(/Included tip/)).toHaveValue(3);
  expect(screen.getByLabelText("Paid by")).toHaveValue("bank_transfer");
});
