// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { OrderMoreMenu } from "./OrderMoreMenu";

const staff = staffTranslator("en-US");

beforeEach(() => navigateTo("/shop/blue-mantis/orders/o1"));

vi.mock("../actions", () => ({ refreshAction: vi.fn(async () => {}), voidAction: vi.fn() }));

const { voidAction } = await import("../actions");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** **Void asks before it posts**. */
describe("the order's More menu", () => {
  it("does not offer an empty menu when there are no order actions", () => {
    const t = staffTranslator("en-US");
    render(
      <OrderMoreMenu
        t={t}
        shopSlug="blue-mantis"
        orderId="11111111-1111-4111-8111-111111111111"
        canDisputeSheet={false}
        canVoid={false}
        stripeOpen={false}
        demo={false}
      />,
    );
    expect(screen.queryByRole("button", { name: t("orders.detail.more") })).toBeNull();
  });

  it("asks before voiding the Stripe invoice, and sends nothing on Cancel", async () => {
    const t = staffTranslator("en-US");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <OrderMoreMenu
        t={t}
        shopSlug="blue-mantis"
        orderId="11111111-1111-4111-8111-111111111111"
        canDisputeSheet={false}
        canVoid
        stripeOpen
        demo={false}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: t("orders.detail.more") }));
    await userEvent.click(screen.getByRole("button", { name: staff("orders.detail.voidOrder") }));
    expect(confirm).toHaveBeenCalledWith(t("orders.detail.voidConfirm"));
    expect(voidAction).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps Void from whoever may not void (demo: %s)", async (demo) => {
    render(
      <OrderMoreMenu
        t={staff}
        shopSlug="blue-mantis"
        orderId="11111111-1111-4111-8111-111111111111"
        canDisputeSheet={false}
        canVoid={false}
        stripeOpen
        demo={demo}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: staff("orders.detail.more") }));
    screen.getByRole("button", { name: staff("orders.detail.refreshStatus") });
    expect(screen.queryByRole("button", { name: staff("orders.detail.voidOrder") })).toBeNull();
  });
});
