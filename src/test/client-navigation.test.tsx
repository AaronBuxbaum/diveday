// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { redirect, usePathname, useRouter, useSearchParams } from "next/navigation";
import { afterEach, describe, expect, it } from "vitest";
import { navigateTo, router } from "@/test/client-navigation";

afterEach(cleanup);

function useLocation() {
  return { pathname: usePathname(), search: useSearchParams(), router: useRouter() };
}

describe("the client navigation hooks", () => {
  it("read the place a test navigated to", () => {
    navigateTo("/shop/blue-mantis/divers", { q: "ana", page: "2" });
    const { result } = renderHook(useLocation);
    expect(result.current.pathname).toBe("/shop/blue-mantis/divers");
    expect(result.current.search.get("q")).toBe("ana");
    expect(result.current.search.toString()).toBe("q=ana&page=2");
  });

  it("hand out search params that cannot be changed in place", () => {
    navigateTo("/offline-manifest", "trip=trip-1");
    const { result } = renderHook(useLocation);
    // @ts-expect-error writing to read-only search params is the mistake under test
    expect(() => result.current.search.set("trip", "x")).toThrow();
  });

  it("keep the same search params across renders until the next navigation", () => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    const { result, rerender } = renderHook(useLocation);
    const first = result.current.search;
    rerender();
    expect(result.current.search).toBe(first);
    navigateTo("/offline-manifest", { trip: "trip-2" });
    rerender();
    expect(result.current.search).not.toBe(first);
    expect(result.current.search.get("trip")).toBe("trip-2");
  });

  it("record what the router was asked to do", () => {
    const { result } = renderHook(useLocation);
    result.current.router.push("/shop/blue-mantis/trips/t-1");
    result.current.router.refresh();
    expect(router.push).toHaveBeenCalledWith("/shop/blue-mantis/trips/t-1");
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(result.current.router).toBe(router);
    router.bfcacheId = "_b_4_";
    expect(useRouter().bfcacheId).toBe("_b_4_");
  });

  it("start each test at the root, with nothing recorded and the first visit", () => {
    const { result } = renderHook(useLocation);
    expect(result.current.pathname).toBe("/");
    expect(result.current.search.toString()).toBe("");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(router.bfcacheId).toBe("_b_0_");
  });

  it("leave redirect to Next in a file without the harness", () => {
    expect(() => redirect("/elsewhere")).toThrow("NEXT_REDIRECT");
  });
});
