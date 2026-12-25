// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useUnloadWarning } from "./use-unload-warning";

function closing(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it("asks before the tab closes only while there is unsaved work", () => {
  const { rerender, unmount } = renderHook(({ unsaved }) => useUnloadWarning(unsaved), {
    initialProps: { unsaved: false },
  });
  expect(closing()).toBe(false);
  rerender({ unsaved: true });
  expect(closing()).toBe(true);
  rerender({ unsaved: false });
  expect(closing()).toBe(false);
  rerender({ unsaved: true });
  unmount();
  expect(closing()).toBe(false);
});
