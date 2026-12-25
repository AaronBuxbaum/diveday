// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFacebookSdk } from "./use-facebook-sdk";

afterEach(() => {
  delete window.FB;
  delete window.fbAsyncInit;
  document.getElementById("facebook-jssdk")?.remove();
});

it("is ready once Meta's script has started the SDK for this app", () => {
  const { result } = renderHook(() => useFacebookSdk("app-1", vi.fn()));
  expect(document.getElementById("facebook-jssdk")).not.toBeNull();
  expect(result.current).toBe(false);
  const init = vi.fn();
  window.FB = { init, login: vi.fn() };
  act(() => window.fbAsyncInit?.());
  expect(init).toHaveBeenCalledWith(expect.objectContaining({ appId: "app-1" }));
  expect(result.current).toBe(true);
});

it("hands on a message from Facebook and nobody else's", () => {
  const onMessage = vi.fn();
  renderHook(() => useFacebookSdk("app-1", onMessage));
  window.dispatchEvent(new MessageEvent("message", { origin: "https://evil.test", data: "no" }));
  window.dispatchEvent(
    new MessageEvent("message", { origin: "https://www.facebook.com", data: "yes" }),
  );
  expect(onMessage.mock.calls).toEqual([["yes"]]);
});
