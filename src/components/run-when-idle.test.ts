import { afterEach, expect, it, vi } from "vitest";
import { runWhenIdle } from "./run-when-idle";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("waits for the browser's idle moment, and no longer than four seconds", () => {
  const requestIdleCallback = vi.fn();
  vi.stubGlobal("window", { requestIdleCallback });
  const run = vi.fn();
  runWhenIdle(run);
  expect(run).not.toHaveBeenCalled();
  expect(requestIdleCallback).toHaveBeenCalledWith(run, { timeout: 4000 });
});

it("still runs in a browser with no idle callback", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", {});
  const run = vi.fn();
  runWhenIdle(run);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledOnce();
});
