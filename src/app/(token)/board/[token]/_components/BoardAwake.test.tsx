// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { router } from "@/test/client-navigation";
import { BoardAwake, STALE_AFTER_MS } from "./BoardAwake";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the board's stale line", () => {
  it("stays quiet while refreshes land, and speaks once the last one is over three minutes old", () => {
    const { rerender } = render(<BoardAwake renderedAt={1} stale="Not updated since 07:42" />);
    expect(screen.queryByText("Not updated since 07:42")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(STALE_AFTER_MS - 1_000);
    });
    // A refresh lands: the clock starts again from the new render.
    rerender(<BoardAwake renderedAt={2} stale="Not updated since 07:44" />);
    act(() => {
      vi.advanceTimersByTime(STALE_AFTER_MS - 1_000);
    });
    expect(screen.queryByText(/Not updated since/)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("Not updated since 07:44")).toBeTruthy();
  });

  it("refreshes the board every five minutes and stops when it leaves", async () => {
    const { unmount } = render(<BoardAwake renderedAt={1} stale="Not updated" />);
    await act(() => vi.advanceTimersByTime(5 * 60_000 - 1));
    expect(router.refresh).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    unmount();
    await act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
