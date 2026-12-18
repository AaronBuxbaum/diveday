// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { navigateTo, router } from "@/test/client-navigation";
import { OrdersToolbar } from "./OrdersToolbar";

beforeEach(() => navigateTo("/shop/blue-mantis/orders"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const copy = {
  searchLabel: "Search orders",
  searchPlaceholder: "Name",
  statusLabel: "Status",
  statusAll: "All",
  statuses: [{ value: "paid", label: "Paid" }],
  rangeLabel: "Range",
  rangeRecent: "Recent",
  rangeAll: "All time",
  rangeCustom: "Custom",
  fromLabel: "From",
  toLabel: "To",
  clear: "Clear",
} as never;

function setup() {
  return render(<OrdersToolbar q="" status="" range="recent" from="" to="" copy={copy} />);
}

it("publishes the hydrated flag on the search box", () => {
  setup();
  expect(screen.getByRole("searchbox").getAttribute("data-hydrated")).toBe("true");
});

it("applies a typed search 300ms after the last keystroke", () => {
  vi.useFakeTimers();
  setup();
  const box = screen.getByRole("searchbox");
  fireEvent.input(box, { target: { value: "na" } });
  act(() => vi.advanceTimersByTime(200));
  fireEvent.input(box, { target: { value: "nadia" } });
  act(() => vi.advanceTimersByTime(299));
  expect(router.replace).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(router.replace).toHaveBeenCalledTimes(1);
});

it("drops a pending search when it leaves", () => {
  vi.useFakeTimers();
  const { unmount } = setup();
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "nadia" } });
  unmount();
  act(() => vi.advanceTimersByTime(1000));
  expect(router.replace).not.toHaveBeenCalled();
});
