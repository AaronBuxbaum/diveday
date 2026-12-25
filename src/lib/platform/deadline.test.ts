import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { abortAfter, failAfter, runLaterWithoutHoldingExit } from "./deadline";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("abortAfter", () => {
  it("aborts at the deadline", async () => {
    const { controller } = abortAfter(100);
    await vi.advanceTimersByTimeAsync(99);
    expect(controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(controller.signal.aborted).toBe(true);
  });

  it("never aborts once cancelled", async () => {
    const { controller, cancel } = abortAfter(100);
    cancel();
    await vi.advanceTimersByTimeAsync(200);
    expect(controller.signal.aborted).toBe(false);
  });
});

describe("failAfter", () => {
  it("answers with the work when it settles first", async () => {
    await expect(
      failAfter(
        100,
        () => new Error("late"),
        async () => "sent",
      ),
    ).resolves.toBe("sent");
  });

  it("rejects and aborts when the work ignores its signal", async () => {
    let signal: AbortSignal | undefined;
    const waited = failAfter(
      100,
      () => new Error("late"),
      (given) => {
        signal = given;
        return new Promise<never>(() => {});
      },
    );
    const assertion = expect(waited).rejects.toThrow("late");
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });
});

describe("runLaterWithoutHoldingExit", () => {
  it("runs the task after the delay", async () => {
    const task = vi.fn();
    runLaterWithoutHoldingExit(100, task);
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledOnce();
  });
});
