import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerWithin } from "./answer-within";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("gives the answer that came in time, and leaves no timer behind", async () => {
  await expect(answerWithin(Promise.resolve("sent"), 1000, "late")).resolves.toBe("sent");
  expect(vi.getTimerCount()).toBe(0);
});

it("gives up on an answer that is still out", async () => {
  const waited = answerWithin(new Promise<string>(() => {}), 1000, "late");
  await vi.advanceTimersByTimeAsync(1000);
  await expect(waited).resolves.toBe("late");
});

it("passes a failure on", async () => {
  await expect(answerWithin(Promise.reject(new Error("no signal")), 1000, "late")).rejects.toThrow(
    "no signal",
  );
});
