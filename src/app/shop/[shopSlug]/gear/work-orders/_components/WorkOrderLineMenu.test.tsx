// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keptTypedKey } from "@/components/kept-typed-scope";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { WorkOrderLineMenu } from "./WorkOrderLineMenu";

const staff = staffTranslator("en-US");

beforeEach(() => navigateTo("/shop/blue-mantis/gear/work-orders/ticket"));

const { updateLine } = vi.hoisted(() => ({ updateLine: vi.fn(async () => {}) }));
vi.mock("../actions", () => ({
  updateWorkOrderLineAction: updateLine,
  deleteWorkOrderLineAction: vi.fn(),
}));
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  updateLine.mockReset();
  updateLine.mockResolvedValue(undefined);
});
const scope = "shop.staff.ticket.line-1";
function menu(notice?: string) {
  return (
    <WorkOrderLineMenu
      workOrderId="ticket"
      line={{
        id: "line-1",
        kind: "part",
        description: "Old seal",
        quantity: "1",
        unitAmount: "12",
      }}
      label="Change Old seal"
      maxDescription={200}
      scope={scope}
      notice={notice}
      refusal={
        notice === "invalid-amount"
          ? { field: "unitAmount", message: "Check the price." }
          : undefined
      }
    />
  );
}
async function submitTyped(container: HTMLElement) {
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Corrected seal" } });
  fireEvent.change(screen.getByLabelText(staff("workOrders.form.unitAmount")), {
    target: { value: "bad" },
  });
  const form = container.querySelector("form");
  if (!form) throw new Error("Missing edit form");
  await act(async () => {
    fireEvent.submit(form);
  });
}
it("reopens the refused line and retains its attempted fields through a redirect remount", async () => {
  const first = renderStaff(menu());
  fireEvent.click(screen.getByRole("button", { name: "Change Old seal" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await submitTyped(first.container);
  first.unmount();
  renderStaff(menu("invalid-amount"));
  expect(screen.getByLabelText("Description")).toHaveValue("Corrected seal");
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toHaveValue("bad");
  expect(screen.getByText("Check the price.").closest("form")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByLabelText(staff("workOrders.form.unitAmount"))).toBeNull();
  expect(screen.getByRole("button", { name: "Change Old seal" })).toHaveFocus();
});
it("clears the saved line draft after remount even while its editor is folded", async () => {
  const first = renderStaff(menu());
  fireEvent.click(screen.getByRole("button", { name: "Change Old seal" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await submitTyped(first.container);
  first.unmount();
  window.sessionStorage.setItem(keptTypedKey("work-order-edit-line", scope), "kept");
  renderStaff(menu("line-saved"));
  expect(window.sessionStorage.getItem(keptTypedKey("work-order-edit-line", scope))).toBeNull();
});

it("keeps a refused attempt made after a previous success and clears only its later correction", async () => {
  const view = renderStaff(menu("line-saved"));
  fireEvent.click(screen.getByRole("button", { name: "Change Old seal" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  let finish!: () => void;
  updateLine.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Later seal" } });
  fireEvent.change(screen.getByLabelText(staff("workOrders.form.unitAmount")), {
    target: { value: "bad" },
  });
  const form = view.container.querySelector("form");
  if (!form) throw new Error("Missing editor");
  fireEvent.submit(form);
  expect(window.sessionStorage.getItem(keptTypedKey("work-order-edit-line", scope))).not.toBeNull();
  view.rerender(menu("invalid-amount"));
  await act(async () => {
    finish();
  });
  await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toHaveValue("bad");
  expect(screen.getByLabelText("Description")).toHaveValue("Later seal");
  fireEvent.change(screen.getByLabelText(staff("workOrders.form.unitAmount")), {
    target: { value: "15" },
  });
  updateLine.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.submit(form);
  view.rerender(menu("line-saved"));
  await act(async () => {
    finish();
  });
  expect(window.sessionStorage.getItem(keptTypedKey("work-order-edit-line", scope))).toBeNull();
  expect(screen.queryByLabelText(staff("workOrders.form.unitAmount"))).toBeNull();
});

it("reopens a preserved closed menu when its redirect brings a validated refusal", () => {
  const view = renderStaff(menu());
  view.rerender(menu("invalid-amount"));
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toBeVisible();
  expect(screen.getByText("Check the price.")).toBeVisible();
});

it("keeps an explicit close until a new same-code refusal reopens that line", () => {
  const result = menu("invalid-amount");
  const view = renderStaff(result);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByLabelText(staff("workOrders.form.unitAmount"))).toBeNull();
  expect(screen.getByRole("button", { name: "Change Old seal" })).toHaveFocus();
  view.rerender(result);
  expect(screen.queryByLabelText(staff("workOrders.form.unitAmount"))).toBeNull();
  view.rerender(menu("invalid-amount"));
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toBeVisible();
});

it("holds edit controls during its action and restores the refused values before reuse", async () => {
  let finish!: () => void;
  updateLine.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderStaff(menu());
  fireEvent.click(screen.getByRole("button", { name: "Change Old seal" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText(staff("workOrders.form.unitAmount")), {
    target: { value: "bad" },
  });
  const form = view.container.querySelector("form");
  if (!form) throw new Error("Missing editor");
  fireEvent.submit(form);
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toBeDisabled();
  view.rerender(menu("invalid-amount"));
  await act(async () => {
    finish();
  });
  await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toBeEnabled();
  expect(screen.getByLabelText(staff("workOrders.form.unitAmount"))).toHaveValue("bad");
});
