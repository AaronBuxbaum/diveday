// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useReportedNotice } from "./use-reported-notice";

afterEach(cleanup);

describe("useReportedNotice", () => {
  it("reports each change and takes the notice down when the part leaves", () => {
    const report = vi.fn();
    const { rerender, unmount } = renderHook(({ notice }) => useReportedNotice(report, notice), {
      initialProps: { notice: "Aging copy" },
    });
    rerender({ notice: "Aging copy" });
    expect(report.mock.calls).toEqual([["Aging copy"]]);
    rerender({ notice: "Stale copy" });
    expect(report).toHaveBeenLastCalledWith("Stale copy");
    unmount();
    expect(report).toHaveBeenLastCalledWith(null);
  });

  it("does nothing where no frame listens", () => {
    expect(() => renderHook(() => useReportedNotice(undefined, "Aging copy"))).not.toThrow();
  });
});
