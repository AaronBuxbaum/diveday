// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useKeptOnDevice } from "./use-kept-on-device";

afterEach(cleanup);

describe("useKeptOnDevice", () => {
  it("keeps each new page once, and tells the older one it was replaced", () => {
    const asks: (() => boolean)[] = [];
    const keep = vi.fn(async (_page: string, replaced: () => boolean) => {
      asks.push(replaced);
    });
    const { rerender, unmount } = renderHook(({ page }) => useKeptOnDevice(page, keep), {
      initialProps: { page: "first" },
    });
    rerender({ page: "first" });
    expect(keep).toHaveBeenCalledTimes(1);
    expect(asks[0]()).toBe(false);
    rerender({ page: "second" });
    expect(keep).toHaveBeenLastCalledWith("second", expect.any(Function));
    expect(asks.map((ask) => ask())).toEqual([true, false]);
    unmount();
    expect(asks[1]()).toBe(true);
  });
});
