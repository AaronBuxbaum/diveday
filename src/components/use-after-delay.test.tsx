// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAfterDelay } from "./use-after-delay";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("runs the newest callback once, when the wait ends", () => {
  const first = vi.fn();
  const second = vi.fn();
  const { rerender } = renderHook(({ run }) => useAfterDelay(true, 1200, run), {
    initialProps: { run: first },
  });
  pass(1199);
  rerender({ run: second });
  expect(second).not.toHaveBeenCalled();
  pass(1);
  pass(5000);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});

it("does nothing once the wait is called off, and starts over when it resumes", () => {
  const run = vi.fn();
  const { rerender } = renderHook(({ waiting }) => useAfterDelay(waiting, 1200, run), {
    initialProps: { waiting: true },
  });
  pass(1000);
  rerender({ waiting: false });
  pass(5000);
  expect(run).not.toHaveBeenCalled();
  rerender({ waiting: true });
  pass(1199);
  expect(run).not.toHaveBeenCalled();
  pass(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it("cancels the wait on unmount", () => {
  const run = vi.fn();
  renderHook(() => useAfterDelay(true, 1200, run)).unmount();
  pass(5000);
  expect(run).not.toHaveBeenCalled();
});
