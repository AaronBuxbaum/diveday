// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useDeviceOnline } from "./use-device-online";

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value });
}

afterEach(() => setOnline(true));

describe("useDeviceOnline", () => {
  it("starts from the device's signal and follows it both ways", () => {
    setOnline(true);
    const { result } = renderHook(() => useDeviceOnline());
    expect(result.current).toBe(true);
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
  });

  it("stops listening once the screen is gone", () => {
    setOnline(true);
    const { result, unmount } = renderHook(() => useDeviceOnline());
    unmount();
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(true);
  });
});
