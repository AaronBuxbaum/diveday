// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useDebouncedCall } from "./use-debounced-call";

afterEach(() => vi.useRealTimers());

it("runs only the last call, after the pause", () => {
  vi.useFakeTimers();
  const first = vi.fn();
  const second = vi.fn();
  const { result } = renderHook(() => useDebouncedCall(300));
  act(() => result.current.call(first));
  act(() => vi.advanceTimersByTime(200));
  act(() => result.current.call(second));
  act(() => vi.advanceTimersByTime(299));
  expect(second).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});

it("drops a pending call on cancel and on unmount", () => {
  vi.useFakeTimers();
  const run = vi.fn();
  const { result, unmount } = renderHook(() => useDebouncedCall(300));
  act(() => result.current.call(run));
  act(() => result.current.cancel());
  act(() => vi.advanceTimersByTime(1000));
  expect(run).not.toHaveBeenCalled();
  act(() => result.current.call(run));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  act(() => vi.advanceTimersByTime(1000));
  expect(run).not.toHaveBeenCalled();
});
