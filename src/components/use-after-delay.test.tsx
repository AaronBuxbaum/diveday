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

it("runs the newest callback once, when the wait ends", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const { rerender } = renderHook(({ run }) => useAfterDelay(true, 1200, run), {
    initialProps: { run: first },
  });
  await pass(1199);
  rerender({ run: second });
  expect(second).not.toHaveBeenCalled();
  await pass(1);
  await pass(5000);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});

it("does nothing once the wait is called off, and starts over when it resumes", async () => {
  const run = vi.fn();
  const { rerender } = renderHook(({ waiting }) => useAfterDelay(waiting, 1200, run), {
    initialProps: { waiting: true },
  });
  await pass(1000);
  rerender({ waiting: false });
  await pass(5000);
  expect(run).not.toHaveBeenCalled();
  rerender({ waiting: true });
  await pass(1199);
  expect(run).not.toHaveBeenCalled();
  await pass(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it("cancels the wait on unmount", async () => {
  const run = vi.fn();
  renderHook(() => useAfterDelay(true, 1200, run)).unmount();
  await pass(5000);
  expect(run).not.toHaveBeenCalled();
});
