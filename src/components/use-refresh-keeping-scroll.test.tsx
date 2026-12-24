// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { router } from "@/test/client-navigation";
import { useRefreshKeepingScroll } from "./use-refresh-keeping-scroll";

it("refreshes, then puts the page back where it was when the scroll was kept", () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    run(0);
    return 0;
  });
  const { result } = renderHook(() => useRefreshKeepingScroll());

  window.scrollY = 420;
  act(() => result.current.keepScroll());
  window.scrollY = 0;
  act(() => result.current.refresh());

  expect(router.refresh).toHaveBeenCalledOnce();
  expect(scrollTo).toHaveBeenCalledWith({ top: 420, behavior: "auto" });
});
