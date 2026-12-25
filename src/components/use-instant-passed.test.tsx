// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useInstantPassed } from "./use-instant-passed";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const clock = vi.hoisted(() => ({ now: 0 }));
vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowMs: () => clock.now,
}));

function pass(ms: number) {
  clock.now += ms;
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function at(instant: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  clock.now = NOW;
  return renderHook(({ when }) => useInstantPassed(when), { initialProps: { when: instant } });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useInstantPassed", () => {
  it("turns true at the instant, not a millisecond before, and then waits for nothing", () => {
    const { result } = at(NOW + 1000);
    pass(999);
    expect(result.current).toBe(false);
    pass(1);
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is true at once for an instant already here", () => {
    expect(at(NOW).result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never passes an instant that cannot be read", () => {
    expect(at(Number.NaN).result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits again when the instant is further away than one timer reaches", () => {
    const longest = 2 ** 31 - 1;
    const { result } = at(NOW + longest + 5);
    pass(longest);
    expect(result.current).toBe(false);
    pass(5);
    expect(result.current).toBe(true);
  });

  it("starts over for a new instant and stops with the part", () => {
    const { result, rerender, unmount } = at(NOW - 1);
    rerender({ when: NOW + 10 });
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
