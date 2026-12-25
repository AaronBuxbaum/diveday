// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginOfflineTenantVerificationRound } from "@/features/boarding/offline";
import { fetchOfflineManifestShopSlug } from "@/lib/boarding/offline-manifest-identity";
import { useOfflineTenant } from "./use-offline-tenant";

// The slug mock stands for the identity answer; `signedOut` turns it into a 401.
const answer = { signedOut: false };
vi.mock("@/lib/boarding/offline-manifest-identity", () => {
  const fetchOfflineManifestShopSlug = vi.fn();
  return {
    fetchOfflineManifestShopSlug,
    fetchOfflineManifestIdentity: async () => {
      const shopSlug = await fetchOfflineManifestShopSlug();
      if (answer.signedOut) return { signedOut: true, words: null };
      return shopSlug ? { shopSlug } : null;
    },
  };
});
vi.mock("@/features/boarding/offline", () => ({
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
}));

const lookup = vi.mocked(fetchOfflineManifestShopSlug);
const beginRound = vi.mocked(beginOfflineTenantVerificationRound);

beforeEach(() => {
  answer.signedOut = false;
  lookup.mockReset();
  beginRound.mockReset().mockResolvedValue(1);
});

describe("useOfflineTenant", () => {
  it("knows a 401 means signed out, not no signal (mobile-dock-04)", async () => {
    answer.signedOut = true;
    lookup.mockResolvedValue(null);
    const { result, rerender } = renderHook(() => useOfflineTenant());
    expect(await result.current.resolveTenant()).toBeNull();
    rerender();
    expect(result.current.signedOut).toBe(true);
    expect(result.current.signedOutRef.current).toBe(true);
  });

  it("shares one lookup between two callers in the same round, and caches the answer", async () => {
    lookup.mockResolvedValue("blue-mantis");
    const { result } = renderHook(() => useOfflineTenant());
    const [first, second] = await Promise.all([
      result.current.resolveTenant(),
      result.current.resolveTenant(),
    ]);
    expect([first, second]).toEqual(["blue-mantis", "blue-mantis"]);
    expect(await result.current.resolveTenant()).toBe("blue-mantis");
    expect(result.current.tenantSlugRef.current).toBe("blue-mantis");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(beginRound).toHaveBeenCalledTimes(1);
    expect(beginRound.mock.invocationCallOrder[0]).toBeLessThan(lookup.mock.invocationCallOrder[0]);
  });

  it("caches no answer when the server gives none, and asks again next time", async () => {
    lookup.mockResolvedValue(null);
    const { result } = renderHook(() => useOfflineTenant());
    expect(await result.current.resolveTenant()).toBeNull();
    expect(await result.current.resolveTenant()).toBeNull();
    expect(result.current.tenantSlugRef.current).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("does not let a pre-invalidation lookup restore a stale tenant", async () => {
    let resolveOld: (slug: string | null) => void = () => {};
    lookup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    lookup.mockResolvedValueOnce("reef-runners");
    const { result } = renderHook(() => useOfflineTenant());
    const oldLookup = result.current.resolveTenant();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    result.current.invalidateTenantLookup();
    resolveOld("blue-mantis");
    const oldAnswer = await oldLookup;
    expect(oldAnswer).toBeNull();
    expect(result.current.tenantSlugRef.current).toBeNull();
    expect(await result.current.resolveTenant()).toBe("reef-runners");
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe("useOfflineTenant across an invalidation", () => {
  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((settle) => {
      resolve = settle;
    });
    return { promise, resolve };
  }

  it("starts out not signed out", () => {
    const { result } = renderHook(() => useOfflineTenant());
    expect(result.current.signedOut).toBe(false);
    expect(result.current.signedOutRef.current).toBe(false);
  });

  it("drops a round opened before the invalidation, and asks nothing on it", async () => {
    const round = deferred<number>();
    beginRound.mockReturnValueOnce(round.promise);
    lookup.mockResolvedValue("blue-mantis");
    const { result } = renderHook(() => useOfflineTenant());
    const stale = result.current.resolveTenant();
    result.current.invalidateTenantLookup();
    round.resolve(5);
    expect(await stale).toBeNull();
    expect(result.current.getTenantRound()).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("lets a stale lookup's ending leave the fresh one shared", async () => {
    const old = deferred<string | null>();
    const fresh = deferred<string | null>();
    lookup.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const { result } = renderHook(() => useOfflineTenant());
    const stale = result.current.resolveTenant();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    result.current.invalidateTenantLookup();
    const first = result.current.resolveTenant();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    old.resolve("other-shop");
    expect(await stale).toBeNull();
    const second = result.current.resolveTenant();
    fresh.resolve("blue-mantis");
    expect(await Promise.all([first, second])).toEqual(["blue-mantis", "blue-mantis"]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
