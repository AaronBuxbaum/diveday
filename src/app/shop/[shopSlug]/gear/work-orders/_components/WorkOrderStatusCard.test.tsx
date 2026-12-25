// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { StatusCardWorkOrder } from "./WorkOrderStatusCard";

vi.mock("../actions", () => ({
  restoreWorkOrderAction: vi.fn(),
  setWorkOrderStatusAction: vi.fn(),
}));

const { WorkOrderStatusCard } = await import("./WorkOrderStatusCard");

afterEach(cleanup);

const t = staffTranslator("en-US");
const received: StatusCardWorkOrder = { id: "wo-1", status: "received", outcome: null };

/**
 * UX review 2026-10-10, item 25: the moves read as a segmented control whose
 * filled segment was the current status. They are actions, captioned as moves.
 */
describe("WorkOrderStatusCard", () => {
  it("captions its buttons as moves, in one labelled group of buttons", () => {
    render(<WorkOrderStatusCard workOrder={received} subject="customer" readOnly={false} t={t} />);
    const group = screen.getByRole("group", { name: t("workOrders.detail.moveTo") });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(1);
    // A move is never drawn as a pressed segment: nothing is aria-pressed or a radio.
    for (const button of buttons) expect(button).not.toHaveAttribute("aria-pressed");
    expect(screen.queryByRole("radio")).toBeNull();
    // The current status is not one of the moves.
    expect(
      within(group).queryByRole("button", { name: t("workOrders.status.received") }),
    ).toBeNull();
  });

  it("says where the ticket is as a pill in the row, and fills no move (A29)", () => {
    render(<WorkOrderStatusCard workOrder={received} subject="customer" readOnly={false} t={t} />);
    const group = screen.getByRole("group", { name: t("workOrders.detail.moveTo") });
    expect(within(group).getByText(t("workOrders.status.received")).closest("button")).toBeNull();
    expect(within(group).getByRole("button", { name: "In progress" })).toBeVisible();
    expect(
      within(group).queryByRole("button", { name: t("workOrders.status.waiting_on_parts") }),
    ).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: t("workOrders.detail.otherMoves") }));
    const move = within(group).getByRole("button", {
      name: t("workOrders.status.waiting_on_parts"),
    });
    expect(move.closest("form")).toHaveFormValues({
      workOrderId: "wo-1",
      status: "waiting_on_parts",
    });
  });
});
