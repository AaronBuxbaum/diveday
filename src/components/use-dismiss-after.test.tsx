// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useDismissAfter } from "./use-dismiss-after";

afterEach(() => vi.useRealTimers());

it("shows a flashed value, then returns to rest after the wait", () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 4000));
  act(() => result.current[2]("copied"));
  expect(result.current[0]).toBe("copied");
  act(() => vi.advanceTimersByTime(3999));
  expect(result.current[0]).toBe("copied");
  act(() => vi.advanceTimersByTime(1));
  expect(result.current[0]).toBe("idle");
});

it("restarts the wait on a second flash", () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[2]("a"));
  act(() => vi.advanceTimersByTime(800));
  act(() => result.current[2]("b"));
  act(() => vi.advanceTimersByTime(800));
  expect(result.current[0]).toBe("b");
  act(() => vi.advanceTimersByTime(200));
  expect(result.current[0]).toBe("idle");
});

it("sets a value outright without starting a return", () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[1]("failed"));
  act(() => vi.advanceTimersByTime(5000));
  expect(result.current[0]).toBe("failed");
});

it("ends a pending return when it unmounts", () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[2]("a"));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
