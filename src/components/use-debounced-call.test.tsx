// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useDebouncedCall } from "./use-debounced-call";

afterEach(() => vi.useRealTimers());

it("runs only the last call, after the pause", async () => {
  vi.useFakeTimers();
  const first = vi.fn();
  const second = vi.fn();
  const { result } = renderHook(() => useDebouncedCall(300));
  act(() => result.current.call(first));
  await act(() => vi.advanceTimersByTime(200));
  act(() => result.current.call(second));
  await act(() => vi.advanceTimersByTime(299));
  expect(second).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});

it("drops a pending call on cancel and on unmount", async () => {
  vi.useFakeTimers();
  const run = vi.fn();
  const { result, unmount } = renderHook(() => useDebouncedCall(300));
  act(() => result.current.call(run));
  act(() => result.current.cancel());
  await act(() => vi.advanceTimersByTime(1000));
  expect(run).not.toHaveBeenCalled();
  act(() => result.current.call(run));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.advanceTimersByTime(1000));
  expect(run).not.toHaveBeenCalled();
});
