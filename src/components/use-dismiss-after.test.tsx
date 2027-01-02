// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useDismissAfter } from "./use-dismiss-after";

afterEach(() => vi.useRealTimers());

it("shows a flashed value, then returns to rest after the wait", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 4000));
  act(() => result.current[2]("copied"));
  expect(result.current[0]).toBe("copied");
  await act(() => vi.advanceTimersByTime(3999));
  expect(result.current[0]).toBe("copied");
  await act(() => vi.advanceTimersByTime(1));
  expect(result.current[0]).toBe("idle");
});

it("restarts the wait on a second flash", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[2]("a"));
  await act(() => vi.advanceTimersByTime(800));
  act(() => result.current[2]("b"));
  await act(() => vi.advanceTimersByTime(800));
  expect(result.current[0]).toBe("b");
  await act(() => vi.advanceTimersByTime(200));
  expect(result.current[0]).toBe("idle");
});

it("sets a value outright without starting a return", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[1]("failed"));
  await act(() => vi.advanceTimersByTime(5000));
  expect(result.current[0]).toBe("failed");
});

it("ends a pending return when it unmounts", () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useDismissAfter("idle", 1000));
  act(() => result.current[2]("a"));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
