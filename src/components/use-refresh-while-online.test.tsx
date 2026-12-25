// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useRefreshWhileOnline } from "./use-refresh-while-online";

const online = (value: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
const visible = (value: DocumentVisibilityState) =>
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(value);

function mount() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const refresh = vi.fn();
  const onReconnect = vi.fn();
  const { unmount } = renderHook(() =>
    useRefreshWhileOnline({ everyMs: 1000, refresh, onReconnect }),
  );
  return { refresh, onReconnect, unmount };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useRefreshWhileOnline", () => {
  it("refreshes on the interval, on coming back into view, and hears signal return", () => {
    online(true);
    const { refresh, onReconnect } = mount();
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    visible("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(2);
    visible("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("online"));
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("stays quiet with no signal", () => {
    online(false);
    visible("visible");
    const { refresh, onReconnect } = mount();
    vi.advanceTimersByTime(1000);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    expect(refresh).not.toHaveBeenCalled();
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("stops with the part", () => {
    online(true);
    visible("visible");
    const { refresh, onReconnect, unmount } = mount();
    unmount();
    vi.advanceTimersByTime(1000);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    expect(refresh).not.toHaveBeenCalled();
    expect(onReconnect).not.toHaveBeenCalled();
  });
});
