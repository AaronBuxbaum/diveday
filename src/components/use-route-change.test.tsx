// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { navigateTo } from "@/test/client-navigation";
import { useRouteChange } from "./use-route-change";

it("runs on a change of route, not on the first page, and cleans up at the next", () => {
  navigateTo("/shop/blue-mantis");
  const leave = vi.fn();
  const arrive = vi.fn(() => leave);
  const { rerender } = renderHook(() => useRouteChange(arrive));
  rerender();
  expect(arrive).not.toHaveBeenCalled();

  navigateTo("/shop/blue-mantis/divers");
  act(() => rerender());
  expect(arrive).toHaveBeenCalledTimes(1);
  expect(leave).not.toHaveBeenCalled();

  navigateTo("/shop/blue-mantis/trips");
  act(() => rerender());
  expect(arrive).toHaveBeenCalledTimes(2);
  expect(leave).toHaveBeenCalledTimes(1);
});
