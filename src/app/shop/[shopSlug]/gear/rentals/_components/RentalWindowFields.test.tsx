// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { navigateTo, router } from "@/test/client-navigation";
import { RentalWindowFields } from "./RentalWindowFields";

beforeEach(() => navigateTo("/shop/blue-mantis/gear/rentals"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function setup() {
  return render(
    <RentalWindowFields
      personId="p1"
      from="2026-08-01"
      until="2026-08-03"
      todayLocal="2026-07-01"
      fromLabel="From"
      untilLabel="Until"
      status={<span>2 days</span>}
    />,
  );
}

it("reads the units again 350ms after a valid date settles, once for a burst", async () => {
  vi.useFakeTimers();
  setup();
  const until = screen.getByLabelText("Until");
  fireEvent.change(until, { target: { value: "2026-08-04" } });
  await act(() => vi.advanceTimersByTime(200));
  fireEvent.change(until, { target: { value: "2026-08-05" } });
  await act(() => vi.advanceTimersByTime(349));
  expect(router.replace).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  expect(router.replace).toHaveBeenCalledTimes(1);
});

it("waits while the field is empty", async () => {
  vi.useFakeTimers();
  setup();
  fireEvent.change(screen.getByLabelText("Until"), { target: { value: "" } });
  await act(() => vi.advanceTimersByTime(1000));
  expect(router.replace).not.toHaveBeenCalled();
});

it("drops a pending read when it leaves", async () => {
  vi.useFakeTimers();
  const { unmount } = setup();
  fireEvent.change(screen.getByLabelText("Until"), { target: { value: "2026-08-04" } });
  unmount();
  await act(() => vi.advanceTimersByTime(1000));
  expect(router.replace).not.toHaveBeenCalled();
});
