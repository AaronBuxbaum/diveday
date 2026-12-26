// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOfflineManifests, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import type { TripSyncResult } from "./use-reconcile-once";
import { useSelectedTripInventoryStatus, useVerifiedTripStatus } from "./use-selected-trip-status";
import { envelope } from "./view-fixtures.test-support";

vi.mock("@/features/boarding/offline", () => ({
  listOfflineManifests: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(),
  syncOfflineManifest: vi.fn(),
}));

const t = offlineManifestTranslator("en-US");
const caughtUp = t("shared.offlineManifest.reconcile.allCaughtUp");
const waiting = (count: number) => t("shared.offlineManifest.reconcile.pendingWaiting", { count });
const SHOP = "blue-mantis";

const syncedCopy = (copy = envelope("trip-1", "Reef")): TripSyncResult => ({
  tripId: "trip-1",
  shopSlug: SHOP,
  envelope: copy,
});

beforeEach(() => {
  vi.mocked(subscribeOfflineManifestChanges).mockReturnValue(() => {});
});
afterEach(cleanup);

describe("a synced trip against what the phone still holds", () => {
  async function said(
    inventory: OfflineManifestEnvelope[],
    synced: TripSyncResult | null = syncedCopy(),
    shop: string | null = SHOP,
  ) {
    vi.mocked(listOfflineManifests).mockResolvedValue(inventory);
    const setMessage = vi.fn();
    const setList = vi.fn();
    const refs = {
      tenantSlugRef: { current: shop },
      verifiedTenantSlugRef: { current: shop },
      lastTripSyncRef: { current: synced },
    };
    const { result } = renderHook(() =>
      useSelectedTripInventoryStatus({
        ...refs,
        tripId: "trip-1",
        verifiedTenantRevision: 0,
        setList,
        setMessage,
        t,
      }),
    );
    await act(async () => {});
    expect(result.current.current).toBe(true);
    expect(setList).toHaveBeenCalledWith(inventory);
    return setMessage.mock.calls.map(([message]) => message);
  }

  it("says all is sent when the phone holds nothing more", async () => {
    expect(await said([envelope("trip-1", "Reef")])).toEqual([caughtUp]);
    expect(await said([])).toEqual([caughtUp]);
  });

  it("counts a mark made since the sync, and not one the sync settled", async () => {
    const settled = anOfflineRollCallEvent({ clientEventId: "sent", syncStatus: "applied" });
    const synced = syncedCopy(envelope("trip-1", "Reef", { events: [settled] }));
    const stillQueued = { ...settled, syncStatus: "pending" as const };
    const since = anOfflineRollCallEvent({ clientEventId: "since" });
    expect(await said([envelope("trip-1", "Reef", { events: [stillQueued] })], synced)).toEqual([
      caughtUp,
    ]);
    expect(
      await said([envelope("trip-1", "Reef", { events: [stillQueued, since] })], synced),
    ).toEqual([waiting(1)]);
  });

  it("counts only this trip of this shop", async () => {
    const events = [anOfflineRollCallEvent()];
    expect(await said([envelope("trip-2", "Wreck", { events })])).toEqual([caughtUp]);
    expect(await said([envelope("trip-1", "Reef", { events, shopSlug: "reef-raiders" })])).toEqual([
      "",
    ]);
  });

  it("says nothing without a sync of this trip for the verified shop", async () => {
    const inventory = [envelope("trip-1", "Reef")];
    expect(await said(inventory, null)).toEqual([]);
    expect(await said(inventory, { ...syncedCopy(), tripId: "trip-2" })).toEqual([]);
    expect(await said(inventory, syncedCopy(), "reef-raiders")).toEqual([]);
    expect(await said(inventory, syncedCopy(), null)).toEqual([]);
    const foreign = envelope("trip-1", "Reef", { shopSlug: "reef-raiders" });
    expect(await said(inventory, syncedCopy(foreign))).toEqual([]);
  });
});

describe("the open trip's first status", () => {
  const ready = t("shared.offlineManifest.reconcile.ready");

  function mount({
    revision = 1,
    copy = envelope("trip-1", "Reef"),
    synced = null,
    purged = false,
    notice = "",
  }: {
    revision?: number;
    copy?: OfflineManifestEnvelope | null;
    synced?: TripSyncResult | null;
    purged?: boolean;
    notice?: string | null;
  } = {}) {
    const setMessage = vi.fn();
    const refs = {
      verifiedTenantSlugRef: { current: SHOP },
      lastTripSyncRef: { current: synced },
      tripPurgedRef: { current: purged },
    };
    const hook = renderHook(
      ({ verifiedTenantRevision }) =>
        useVerifiedTripStatus({
          ...refs,
          tripId: "trip-1",
          envelope: copy,
          verifiedTenantRevision,
          tripNoticeForEnvelope: () => notice,
          setMessage,
          t,
        }),
      { initialProps: { verifiedTenantRevision: revision } },
    );
    return { ...hook, setMessage };
  }

  it("is said once for each verified shop", () => {
    const { rerender, setMessage } = mount();
    expect(setMessage.mock.calls).toEqual([[ready]]);
    rerender({ verifiedTenantRevision: 1 });
    expect(setMessage).toHaveBeenCalledTimes(1);
    rerender({ verifiedTenantRevision: 2 });
    expect(setMessage).toHaveBeenCalledTimes(2);
  });

  it("waits for a verified shop", () => {
    expect(mount({ revision: 0 }).setMessage).not.toHaveBeenCalled();
  });

  it("leaves a purged, missing or already synced trip's words alone", () => {
    expect(mount({ purged: true }).setMessage).not.toHaveBeenCalled();
    expect(mount({ copy: null }).setMessage).not.toHaveBeenCalled();
    expect(mount({ synced: syncedCopy() }).setMessage).not.toHaveBeenCalled();
  });

  it("speaks when the last sync was another trip's or another shop's", () => {
    expect(
      mount({ synced: { ...syncedCopy(), tripId: "trip-2" } }).setMessage,
    ).toHaveBeenCalledWith(ready);
    expect(
      mount({ synced: { ...syncedCopy(), shopSlug: "reef-raiders" } }).setMessage,
    ).toHaveBeenCalledWith(ready);
  });

  it("gives way to a notice of its own", () => {
    expect(mount({ notice: "A note was removed." }).setMessage).toHaveBeenCalledWith("");
  });
});
