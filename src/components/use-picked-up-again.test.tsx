// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePickedUpAgain } from "./use-picked-up-again";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function showPage(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount(listening: boolean) {
  const onReturn = vi.fn();
  const onSignal = vi.fn();
  const hook = renderHook(() => usePickedUpAgain(listening, { onReturn, onSignal }));
  return { onReturn, onSignal, ...hook };
}

it("answers focus, a tab shown again and a reconnect, never a tab put away", () => {
  const { onReturn, onSignal } = mount(true);
  showPage("hidden");
  expect(onReturn).not.toHaveBeenCalled();
  showPage("visible");
  window.dispatchEvent(new Event("focus"));
  expect(onReturn).toHaveBeenCalledTimes(2);
  expect(onSignal).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("online"));
  expect(onSignal).toHaveBeenCalledOnce();
});

it.each([
  ["after it leaves", true],
  ["while it is not listening", false],
])("hears nothing %s", (_when, listening) => {
  const { onReturn, onSignal, unmount } = mount(listening);
  if (listening) unmount();
  showPage("visible");
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  expect(onReturn).not.toHaveBeenCalled();
  expect(onSignal).not.toHaveBeenCalled();
});
