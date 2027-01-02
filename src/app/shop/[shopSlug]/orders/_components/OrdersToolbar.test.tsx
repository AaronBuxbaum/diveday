// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { navigateTo, router } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { OrdersToolbar } from "./OrdersToolbar";

beforeEach(() => navigateTo("/shop/blue-mantis/orders"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function setup() {
  return renderStaff(
    <OrdersToolbar
      q=""
      status=""
      range="recent"
      from=""
      to=""
      statuses={[{ value: "paid", label: "Paid" }]}
      recentDays={90}
      total={3}
    />,
  );
}

it("publishes the hydrated flag on the search box", () => {
  setup();
  expect(screen.getByRole("searchbox").getAttribute("data-hydrated")).toBe("true");
});

it("applies a typed search 300ms after the last keystroke", async () => {
  vi.useFakeTimers();
  setup();
  const box = screen.getByRole("searchbox");
  fireEvent.input(box, { target: { value: "na" } });
  await act(() => vi.advanceTimersByTime(200));
  fireEvent.input(box, { target: { value: "nadia" } });
  await act(() => vi.advanceTimersByTime(299));
  expect(router.replace).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  expect(router.replace).toHaveBeenCalledTimes(1);
});

it("drops a pending search when it leaves", async () => {
  vi.useFakeTimers();
  const { unmount } = setup();
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "nadia" } });
  unmount();
  await act(() => vi.advanceTimersByTime(1000));
  expect(router.replace).not.toHaveBeenCalled();
});
