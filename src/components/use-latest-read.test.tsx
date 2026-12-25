// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onReconnect, useLatestRead } from "./use-latest-read";

type Read = Parameters<typeof useLatestRead>[0];

afterEach(cleanup);

function reader() {
  const runs: { signal: AbortSignal; first: boolean }[] = [];
  const read = (signal: AbortSignal, first: boolean) => void runs.push({ signal, first });
  return { runs, read };
}

describe("useLatestRead", () => {
  it("reads as it appears and again on each reconnect, dropping the run before", () => {
    const { runs, read } = reader();
    renderHook(() => useLatestRead(read, onReconnect));
    expect(runs.map((run) => run.first)).toEqual([true]);
    window.dispatchEvent(new Event("online"));
    expect(runs.map((run) => run.first)).toEqual([true, false]);
    expect(runs.map((run) => run.signal.aborted)).toEqual([true, false]);
  });

  it("drops the open run and stops listening when it leaves", () => {
    const { runs, read } = reader();
    const { unmount } = renderHook(() => useLatestRead(read, onReconnect));
    unmount();
    window.dispatchEvent(new Event("online"));
    expect(runs).toHaveLength(1);
    expect(runs[0]?.signal.aborted).toBe(true);
  });

  it("starts over when the read changes, and only then", () => {
    const before = reader();
    const after = reader();
    const { rerender } = renderHook(({ read }: { read: Read }) => useLatestRead(read), {
      initialProps: { read: before.read },
    });
    rerender({ read: before.read });
    expect(before.runs).toHaveLength(1);
    rerender({ read: after.read });
    expect(before.runs[0]?.signal.aborted).toBe(true);
    expect(after.runs.map((run) => run.first)).toEqual([true]);
  });

  it("subscribes to nothing while there is nothing to read", () => {
    const subscribe = vi.fn(() => () => {});
    renderHook(() => useLatestRead(null, subscribe));
    expect(subscribe).not.toHaveBeenCalled();
  });
});
