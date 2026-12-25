// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useTouchScrollBlocked } from "./use-touch-scroll-blocked";

const scrolls = () =>
  document.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }));

it("cancels a touch scroll only while blocked", () => {
  const { rerender, unmount } = renderHook(({ blocked }) => useTouchScrollBlocked(blocked), {
    initialProps: { blocked: false },
  });
  expect(scrolls()).toBe(true);
  rerender({ blocked: true });
  expect(scrolls()).toBe(false);
  rerender({ blocked: false });
  expect(scrolls()).toBe(true);
  rerender({ blocked: true });
  unmount();
  expect(scrolls()).toBe(true);
});
