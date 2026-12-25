import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepStreamAlive } from "./manifest-events";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const held = () => {
  const beat = vi.fn();
  const retire = vi.fn();
  const stop = keepStreamAlive({ beat, beatEveryMs: 100, retire, retireAfterMs: 350 });
  return { beat, retire, stop };
};

it("beats until the stream reaches its age limit", () => {
  const { beat, retire } = held();
  vi.advanceTimersByTime(349);
  expect(beat).toHaveBeenCalledTimes(3);
  expect(retire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(retire).toHaveBeenCalledOnce();
});

it("leaves no timer behind a stream that ended early", () => {
  const { beat, retire, stop } = held();
  stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(beat).not.toHaveBeenCalled();
  expect(retire).not.toHaveBeenCalled();
});
