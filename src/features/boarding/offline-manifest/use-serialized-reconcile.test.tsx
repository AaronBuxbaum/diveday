// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSerializedReconcile } from "./use-serialized-reconcile";

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("useSerializedReconcile", () => {
  it("runs one pass at a time and folds every ask made during it into one more pass", async () => {
    const first = gate();
    const reconcileOnce = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => first.opened)
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useSerializedReconcile(reconcileOnce));
    const running = result.current();
    const second = result.current();
    const third = result.current();
    expect(reconcileOnce).toHaveBeenCalledTimes(1);
    first.open();
    await Promise.all([running, second, third]);
    expect(reconcileOnce).toHaveBeenCalledTimes(2);
  });

  it("starts a fresh pass for an ask after the last one settled", async () => {
    const reconcileOnce = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const { result } = renderHook(() => useSerializedReconcile(reconcileOnce));
    await result.current();
    await result.current();
    expect(reconcileOnce).toHaveBeenCalledTimes(2);
  });

  it("lets go after a failed pass, so the next ask runs", async () => {
    const reconcileOnce = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useSerializedReconcile(reconcileOnce));
    await expect(result.current()).rejects.toThrow("offline");
    await expect(result.current()).resolves.toBeUndefined();
    expect(reconcileOnce).toHaveBeenCalledTimes(2);
  });

  it("hands an ask made during a pass that pass's own promise", async () => {
    const first = gate();
    const reconcileOnce = vi.fn<() => Promise<void>>().mockImplementation(() => first.opened);
    const { result } = renderHook(() => useSerializedReconcile(reconcileOnce));
    const running = result.current();
    const waiting = result.current();
    expect(waiting).toBeInstanceOf(Promise);
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    first.open();
    await running;
    await waiting;
    expect(settled).toBe(true);
  });
});
