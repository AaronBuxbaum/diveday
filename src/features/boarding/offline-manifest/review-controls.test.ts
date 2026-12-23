import { describe, expect, it, vi } from "vitest";
import { offlineReviewControls } from "./review-controls";
import type { SelectedTripStorageState } from "./use-selected-trip-storage";
import { envelope } from "./view-fixtures.test-support";

function controls(opts: { resolved?: string | null; round?: number | null } = {}) {
  const verified = { current: "blue-mantis" as string | null };
  const storage = { current: { changeRevision: 0 } as SelectedTripStorageState };
  const dispatch = vi.fn();
  const made = offlineReviewControls({
    resolveTenant: async () => (opts.resolved === undefined ? "blue-mantis" : opts.resolved),
    getTenantRound: () => (opts.round === undefined ? 2 : opts.round),
    verifiedTenantSlugRef: verified,
    selectedTripStorageRef: storage,
    tripId: "trip-1",
    dispatchSaved: dispatch,
  });
  return { ...made, storage, dispatch };
}

describe("offlineReviewControls", () => {
  it("answers the verified tenant and its round", async () => {
    await expect(controls().reviewTenant()).resolves.toEqual({ shopSlug: "blue-mantis", round: 2 });
  });

  it("answers nothing when no tenant resolves, no round is open, or another shop is signed in", async () => {
    await expect(controls({ resolved: null }).reviewTenant()).resolves.toBeNull();
    await expect(controls({ round: null }).reviewTenant()).resolves.toBeNull();
    await expect(controls({ resolved: "reef-runners" }).reviewTenant()).resolves.toBeNull();
  });

  it("loads a review answer for this tenant's trip and marks the copy changed", () => {
    const made = controls();
    const next = envelope("trip-1", "Two-Tank Reef");
    made.onReviewEnvelope(next);
    expect(made.dispatch).toHaveBeenCalledWith({ type: "loaded", envelope: next });
    expect(made.storage.current.changeRevision).toBe(1);
  });

  it("drops a late answer for another shop or another trip", () => {
    for (const next of [
      envelope("trip-1", "Two-Tank Reef", { shopSlug: "reef-runners" }),
      envelope("trip-2", "Night Dive"),
    ]) {
      const made = controls();
      made.onReviewEnvelope(next);
      expect(made.dispatch).not.toHaveBeenCalled();
      expect(made.storage.current.changeRevision).toBe(0);
    }
  });
});
