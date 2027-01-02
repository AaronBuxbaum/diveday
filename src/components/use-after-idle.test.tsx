// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAfterIdle } from "./use-after-idle";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("turns true when the browser reports idle", () => {
  let run: () => void = () => {};
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
    run = callback;
    return 1;
  });
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  const { result } = renderHook(() => useAfterIdle(200));
  expect(result.current).toBe(false);
  act(() => run());
  expect(result.current).toBe(true);
});

it("falls back to a timeout without requestIdleCallback", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  const { result } = renderHook(() => useAfterIdle(200));
  await act(() => vi.advanceTimersByTime(199));
  expect(result.current).toBe(false);
  await act(() => vi.advanceTimersByTime(1));
  expect(result.current).toBe(true);
});

it("cancels the wait on unmount", () => {
  const cancel = vi.fn();
  vi.stubGlobal("requestIdleCallback", () => 5);
  vi.stubGlobal("cancelIdleCallback", cancel);
  renderHook(() => useAfterIdle(200)).unmount();
  expect(cancel).toHaveBeenCalledWith(5);
});
