// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acknowledgeDiscardedOfflineRecords,
  listOfflineManifests,
  loadOfflineManifest,
  OfflineManifestError,
  readDiscardedOfflineRecords,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { MINUTE_MS } from "@/lib/time/clock";
import { navigateTo } from "@/test/client-navigation";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import type { useCrossShopPurge } from "./use-cross-shop-purge";
import { useSavedManifest } from "./use-saved-manifest";
import { envelope, setOnline } from "./view-fixtures.test-support";

beforeEach(() => navigateTo("/offline-manifest"));
const tenant = vi.hoisted(
  (): {
    slug: string | null;
    setVerified: (slug: string | null) => void;
    signedOutRef: { current: boolean };
  } => ({ slug: "blue-mantis", setVerified: () => {}, signedOutRef: { current: false } }),
);
type PurgeOptions = Parameters<typeof useCrossShopPurge>[0];
const purgeState = vi.hoisted((): { latest: PurgeOptions | null } => ({
  latest: null,
}));

vi.mock("@/features/boarding/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/boarding/offline")>();
  return {
    ...actual,
    acknowledgeDiscardedOfflineRecords: vi.fn(),
    listOfflineManifests: vi.fn(),
    loadOfflineManifest: vi.fn(),
    readDiscardedOfflineRecords: vi.fn(),
    syncOfflineManifest: vi.fn(),
  };
});
vi.mock("./use-cross-shop-purge", () => ({
  useCrossShopPurge: (options: PurgeOptions) => {
    purgeState.latest = options;
  },
}));
vi.mock("./use-offline-tenant", () => {
  const tenantSlugRef: { current: string | null } = { current: null };
  const getTenantRound = () => 1;
  tenant.setVerified = (slug) => {
    tenantSlugRef.current = slug;
  };
  const resolveTenant = async () => {
    tenantSlugRef.current = tenant.slug;
    return tenant.slug;
  };
  const invalidateTenantLookup = () => {
    tenantSlugRef.current = null;
  };
  const { signedOutRef } = tenant;
  const noteSignedOut = (value: boolean) => {
    signedOutRef.current = value;
  };
  return {
    useOfflineTenant: () => ({
      tenantSlugRef,
      getTenantRound,
      resolveTenant,
      invalidateTenantLookup,
      signedOut: false,
      signedOutRef,
      noteSignedOut,
    }),
  };
});

const acknowledge = vi.mocked(acknowledgeDiscardedOfflineRecords);
const list = vi.mocked(listOfflineManifests);
const load = vi.mocked(loadOfflineManifest);
const readDiscarded = vi.mocked(readDiscardedOfflineRecords);
const sync = vi.mocked(syncOfflineManifest);

const t = offlineManifestTranslator("en-US");

function withEvents(
  tripId: string,
  counts: { pending?: number; rejected?: number },
  shopSlug = "blue-mantis",
): OfflineManifestEnvelope {
  const saved = envelope(tripId, `Trip ${tripId}`, { shopSlug });
  const statuses = [
    ...Array.from({ length: counts.pending ?? 0 }, () => "pending" as const),
    ...Array.from({ length: counts.rejected ?? 0 }, () => "rejected" as const),
  ];
  saved.events = statuses.map((syncStatus, index) =>
    anOfflineRollCallEvent({
      clientEventId: `${syncStatus}-${index}`,
      snapshotId: saved.snapshot.snapshotId,
      snapshotSavedAt: saved.snapshot.savedAt,
      tripId,
      syncStatus,
    }),
  );
  return saved;
}

function at(query: string) {
  navigateTo("/offline-manifest", query);
  return renderHook(() => useSavedManifest(t));
}

beforeEach(() => {
  for (const mock of [acknowledge, list, load, readDiscarded, sync]) mock.mockReset();
  acknowledge.mockResolvedValue(undefined);
  list.mockResolvedValue([]);
  readDiscarded.mockResolvedValue([]);
  tenant.slug = "blue-mantis";
  tenant.setVerified(null);
  tenant.signedOutRef.current = false;
  purgeState.latest = null;
  setOnline(false);
});

afterEach(cleanup);

describe("useSavedManifest when something changes during a sync", () => {
  const line = (key: "allCaughtUp" | "reachError" | "noteMarkNeedsReview") =>
    t(`shared.offlineManifest.reconcile.${key}`);

  async function openTrip(saved = withEvents("trip-1", { pending: 1 })) {
    setOnline(true);
    load.mockResolvedValue(saved);
    const { result } = at("trip=trip-1");
    act(() => purgeState.latest?.onTenantVerified("blue-mantis"));
    await waitFor(() => expect(sync).toHaveBeenCalled());
    await waitFor(() => expect(result.current.envelope).not.toBeNull());
    await act(async () => {});
    act(() => result.current.setMessage("before"));
    return result;
  }

  function heldSync() {
    const held = Promise.withResolvers<OfflineManifestEnvelope | null>();
    sync.mockReturnValueOnce(held.promise);
    return held;
  }

  it("asks nothing of the server while the phone is offline, or with no trip open", async () => {
    sync.mockResolvedValue(null);
    const result = await openTrip();
    sync.mockClear();
    setOnline(false);
    await act(async () => result.current.reconcile());
    setOnline(true);
    const { result: atList } = at("");
    await act(async () => atList.current.reconcile());
    expect(sync).not.toHaveBeenCalled();
  });

  it("promises no retry to a signed-out phone", async () => {
    sync.mockResolvedValue(null);
    const result = await openTrip();
    tenant.slug = null;
    await act(async () => result.current.reconcile());
    expect(result.current.message).toBe(line("reachError"));
    tenant.signedOutRef.current = true;
    await act(async () => result.current.reconcile());
    expect(result.current.message).toBe("");
  });

  it("waits on a sign-in when the server asks for one", async () => {
    sync.mockResolvedValue(null);
    const result = await openTrip();
    sync.mockRejectedValue(new OfflineManifestError("sign_in_required"));
    await act(async () => result.current.reconcile());
    expect(tenant.signedOutRef.current).toBe(true);
    expect(result.current.message).toBe("");
  });

  it("reads the copy again, and shows no older answer, when it changed meanwhile", async () => {
    sync.mockResolvedValue(null);
    const result = await openTrip();
    const held = heldSync();
    const newer = withEvents("trip-1", { pending: 2 });
    let done = Promise.resolve();
    await act(async () => {
      done = result.current.reconcile();
    });
    act(() => result.current.onReviewEnvelope(newer));
    load.mockClear();
    load.mockResolvedValue(newer);
    await act(async () => {
      held.resolve(withEvents("trip-1", {}));
      await done;
    });
    expect(load).toHaveBeenCalledWith("trip-1");
    expect(result.current.envelope?.events).toHaveLength(2);
  });

  it("says nothing of a failure that lands after another shop signed in", async () => {
    sync.mockResolvedValue(null);
    const result = await openTrip();
    const held = heldSync();
    let done = Promise.resolve();
    await act(async () => {
      done = result.current.reconcile();
    });
    act(() => result.current.setMessage("before"));
    await act(async () => {
      tenant.setVerified("reef-runners");
      held.reject(new Error("offline"));
      await done;
    });
    expect(result.current.message).toBe("before");
  });

  it.each([
    ["says all caught up once the phone's list no longer holds the trip", "blue-mantis", true],
    ["says nothing for an answer that belongs to another shop", "reef-runners", false],
  ])("%s", async (_case, answeredShop, speaks) => {
    const inventory = Promise.withResolvers<OfflineManifestEnvelope[]>();
    list.mockReturnValue(inventory.promise);
    sync.mockResolvedValue(withEvents("trip-1", {}, answeredShop));
    const result = await openTrip();
    await act(async () => inventory.resolve([]));
    expect(result.current.message).toBe(speaks ? line("allCaughtUp") : "before");
  });

  it("keeps the line on screen when a purge reports for a shop no longer signed in", async () => {
    const { result } = at("");
    await waitFor(() => expect(result.current.storeRead).toBe(true));
    await act(async () => {});
    act(() => result.current.setMessage("before"));
    tenant.setVerified("reef-runners");
    act(() => purgeState.latest?.onListPurged([], "blue-mantis"));
    expect(result.current.message).toBe("before");
    act(() => purgeState.latest?.onListPurged([], "reef-runners"));
    expect(result.current.message).toBe("");
  });

  it("says a refused mark whose note was removed still needs a look", async () => {
    sync.mockResolvedValue(null);
    const saved = withEvents("trip-1", { rejected: 1 });
    saved.events = saved.events.map((event) => ({
      ...event,
      noteDisposition: "discarded_erasure_cutoff",
    }));
    const result = await openTrip(saved);
    expect(result.current.tripNoteLossMessage).toContain(line("noteMarkNeedsReview"));
  });
});

describe("useSavedManifest once a shop is confirmed, and as time passes", () => {
  it("reads the list again for each shop it confirms, and keeps an earlier failure until it opens", async () => {
    list.mockRejectedValueOnce(new Error("store unreadable"));
    const { result } = at("");
    await waitFor(() => expect(result.current.storeReadFailed).toBe(true));
    expect(result.current.tripId).toBe("");
    const reread = Promise.withResolvers<OfflineManifestEnvelope[]>();
    list.mockReturnValue(reread.promise);
    act(() => purgeState.latest?.onTenantVerified("blue-mantis"));
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.storeReadFailed).toBe(true);
    expect(result.current.message).toBe("");
    await act(async () => reread.resolve([]));
    expect(result.current.storeReadFailed).toBe(false);
  });

  it("never says nothing is saved while it looks again after a failed read", async () => {
    list
      .mockRejectedValueOnce(new Error("store unreadable"))
      .mockReturnValue(new Promise(() => {}));
    const { result } = at("");
    await waitFor(() => expect(result.current.storeReadFailed).toBe(true));
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(result.current.storeReadFailed).toBe(true);
  });

  it("draws itself again each minute, so a copy's age stays true", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let draws = 0;
      renderHook(() => {
        draws += 1;
        return useSavedManifest(t);
      });
      await act(async () => {});
      const before = draws;
      act(() => {
        vi.advanceTimersByTime(MINUTE_MS);
      });
      expect(draws).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a copy is ready again each time its shop is confirmed", async () => {
    load.mockResolvedValue(envelope("trip-1", "Morning Two-Tank"));
    const { result } = at("trip=trip-1");
    await waitFor(() => expect(result.current.storeRead).toBe(true));
    act(() => result.current.setMessage("Something else"));
    act(() => purgeState.latest?.onTenantVerified("blue-mantis"));
    expect(result.current.message).toBe(t("shared.offlineManifest.reconcile.ready"));
  });
});
