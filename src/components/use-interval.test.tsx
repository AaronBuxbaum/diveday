// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useInterval } from "./use-interval";

afterEach(() => vi.useRealTimers());

it("calls the latest tick every period and stops on unmount", async () => {
  vi.useFakeTimers();
  const first = vi.fn();
  const second = vi.fn();
  const { rerender, unmount } = renderHook(({ tick }) => useInterval(tick, 1000), {
    initialProps: { tick: first },
  });
  await act(() => vi.advanceTimersByTime(1000));
  expect(first).toHaveBeenCalledTimes(1);
  rerender({ tick: second });
  await act(() => vi.advanceTimersByTime(2000));
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not run with a null period", () => {
  vi.useFakeTimers();
  const tick = vi.fn();
  renderHook(() => useInterval(tick, null));
  expect(vi.getTimerCount()).toBe(0);
});
