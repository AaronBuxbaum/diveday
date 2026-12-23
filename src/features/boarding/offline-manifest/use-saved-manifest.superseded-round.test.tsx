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
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { navigateTo } from "@/test/client-navigation";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { useSavedManifest } from "./use-saved-manifest";
import { envelope, setOnline } from "./view-fixtures.test-support";

beforeEach(() => navigateTo("/offline-manifest"));
const tenant = vi.hoisted(() => ({
  slug: "blue-mantis" as string | null,
  setVerified: (_slug: string | null) => {},
}));
const purgeState = vi.hoisted(() => ({
  latest: null as null | { tenantChangeRevision: number; onTenantVerified: (slug: string) => void },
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
// The purge round has its own tests (`use-cross-shop-purge.test.tsx`).
vi.mock("./use-cross-shop-purge", () => ({
  useCrossShopPurge: (options: typeof purgeState.latest) => {
    if (options) purgeState.latest = options;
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
  const signedOutRef = { current: false };
  const noteSignedOut = () => {};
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

/** The key, and its values when it has any: enough to tell every status line apart. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as OfflineManifestTranslator;
const line = (key: string) => `shared.offlineManifest.reconcile.${key}`;

/** A saved copy with `pending` and `rejected` roll-call events waiting on the server. */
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
  purgeState.latest = null;
  setOnline(false);
});

afterEach(cleanup);

describe("useSavedManifest when a newer round takes a sync's write", () => {
  const superseded = () => new OfflineManifestError("round_superseded");
  const checks = () => purgeState.latest?.tenantChangeRevision;

  async function openTrip(pending: number) {
    setOnline(true);
    const saved = withEvents("trip-1", { pending });
    load.mockResolvedValue(saved);
    const { result } = at("trip=trip-1");
    await waitFor(() => expect(sync).toHaveBeenCalled());
    await waitFor(() => expect(result.current.envelope).not.toBeNull());
    return result;
  }

  it("keeps the roster and asks once more which shop is signed in", async () => {
    sync.mockRejectedValueOnce(superseded()).mockResolvedValue(null);
    const result = await openTrip(1);
    await waitFor(() => expect(checks()).toBe(1));
    expect(result.current.envelope).not.toBeNull();
    expect(result.current.tenantChangePending).toBe(false);
  });

  it("says it couldn't reach DiveDay when that check gets no answer", async () => {
    sync.mockImplementation(async () => {
      tenant.slug = null;
      throw superseded();
    });
    const result = await openTrip(1);
    await waitFor(() => expect(result.current.message).toBe(line("reachError")));
    expect(result.current.envelope).not.toBeNull();
  });

  it.each([
    ["counts what is waiting", 1, `${line("pendingWaiting")} {"count":1}`],
    ["claims nothing with an empty queue", 0, ""],
  ])("%s after a second loss, and checks no further", async (_, pending, message) => {
    sync.mockRejectedValue(superseded());
    const result = await openTrip(pending);
    await act(async () => result.current.reconcile());
    act(() => result.current.setMessage("before"));
    await act(async () => result.current.reconcile());
    expect(result.current.message).toBe(message);
    expect(checks()).toBe(1);
  });

  it("checks again for a loss after a sync that landed", async () => {
    sync.mockRejectedValue(superseded());
    const result = await openTrip(1);
    await act(async () => result.current.reconcile());
    expect(checks()).toBe(1);
    sync.mockResolvedValue(withEvents("trip-1", {}));
    await act(async () => result.current.reconcile());
    sync.mockRejectedValue(superseded());
    await act(async () => result.current.reconcile());
    expect(checks()).toBe(2);
  });

  it("starts the check that hides the roster when a sync finds another shop signed in", async () => {
    sync.mockResolvedValue(withEvents("trip-1", {}));
    const result = await openTrip(1);
    act(() => purgeState.latest?.onTenantVerified("blue-mantis"));
    await act(async () => result.current.reconcile());
    expect(checks()).toBe(0);
    tenant.slug = "reef-runners";
    sync.mockClear();
    await act(async () => result.current.reconcile());
    expect(checks()).toBe(1);
    expect(sync).not.toHaveBeenCalled();
  });

  it("starts no check for a copy already known to be another shop's", async () => {
    setOnline(true);
    load.mockResolvedValue(withEvents("trip-1", { pending: 1 }, "reef-runners"));
    const { result } = at("trip=trip-1");
    act(() => purgeState.latest?.onTenantVerified("blue-mantis"));
    await act(async () => result.current.reconcile());
    expect(checks()).toBe(0);
    expect(sync).not.toHaveBeenCalled();
  });
});
