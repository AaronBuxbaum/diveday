// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSupersededRound } from "./use-superseded-round";

function tab({ slug = "blue-mantis", round = 4 }: { slug?: string | null; round?: number } = {}) {
  const spies = { invalidateTenantLookup: vi.fn(), verifyAgain: vi.fn() };
  const { result } = renderHook(() =>
    useSupersededRound({
      tenantSlugRef: { current: slug },
      getTenantRound: () => round,
      ...spies,
    }),
  );
  return { ...result.current, ...spies };
}

describe("useSupersededRound", () => {
  it.each([
    ["is looking up the shop", { slug: null }],
    ["already began a newer round", { round: 5 }],
  ])("starts nothing when this tab %s", (_, state) => {
    const { onRoundSuperseded, invalidateTenantLookup, verifyAgain } = tab(state);
    expect(onRoundSuperseded("blue-mantis", 4)).toBe("verifying");
    expect(invalidateTenantLookup).not.toHaveBeenCalled();
    expect(verifyAgain).not.toHaveBeenCalled();
  });

  it("checks once when another tab began the round, then waits until a sync lands", () => {
    const { onRoundSuperseded, onRoundLanded, invalidateTenantLookup, verifyAgain } = tab();
    expect(onRoundSuperseded("blue-mantis", 4)).toBe("verifying");
    expect(onRoundSuperseded("blue-mantis", 4)).toBe("waiting");
    expect(invalidateTenantLookup).toHaveBeenCalledTimes(2);
    expect(verifyAgain).toHaveBeenCalledTimes(1);

    onRoundLanded();
    expect(onRoundSuperseded("blue-mantis", 4)).toBe("verifying");
    expect(verifyAgain).toHaveBeenCalledTimes(2);
  });
});
