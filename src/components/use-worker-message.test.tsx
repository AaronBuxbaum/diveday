// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useWorkerMessage } from "./use-worker-message";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("useWorkerMessage", () => {
  it("hears messages of its type until the part leaves", () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
    const heard = vi.fn();
    const { unmount } = renderHook(() => useWorkerMessage("CHANGED", heard));
    const post = (data: unknown) => worker.dispatchEvent(new MessageEvent("message", { data }));
    post({ type: "OTHER" });
    post(null);
    expect(heard).not.toHaveBeenCalled();
    post({ type: "CHANGED", tripId: "trip-1" });
    expect(heard.mock.calls).toEqual([[{ type: "CHANGED", tripId: "trip-1" }]]);
    unmount();
    post({ type: "CHANGED" });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("does without in a browser that has no service worker", () => {
    expect(() => renderHook(() => useWorkerMessage("CHANGED", vi.fn()))).not.toThrow();
  });
});
