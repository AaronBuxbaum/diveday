import {
  claimOfflineManifestSnapshot,
  fetchOfflineManifestIdentity,
  fetchOfflineManifestShopSlug,
  OFFLINE_MANIFEST_STALE_READ,
} from "@/lib/boarding/offline-manifest-identity";
// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetForTests as resetManifestRereadForTests } from "@/components/manifest-stale-generation";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  OfflineManifestError,
  primeOfflineManifestShell,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { router } from "@/test/client-navigation";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { __resetForTests as forgetSavedOfflineReads } from "./save-turn";
import { useOfflineManifestSync } from "./use-offline-manifest-sync";

vi.mock("@/features/boarding/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/boarding/offline")>();
  return {
    OfflineManifestError: actual.OfflineManifestError,
    subscribeOfflineManifestChanges: actual.subscribeOfflineManifestChanges,
    beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
    loadOfflineManifest: vi.fn(),
    primeOfflineManifestShell: vi.fn(),
    saveOfflineManifest: vi.fn(),
    syncOfflineManifest: vi.fn(),
  };
});

vi.mock("@/lib/boarding/offline-manifest-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/boarding/offline-manifest-identity")>()),
  claimOfflineManifestSnapshot: vi.fn(),
  fetchOfflineManifestIdentity: vi.fn(),
  fetchOfflineManifestShopSlug: vi.fn(),
}));

const TRIP_ID = "11111111-1111-1111-1111-111111111111";

const t = staffTranslator("en-US");
const words = {
  reconcileCaughtUp: t("trips.offlineManifestManager.reconcileCaughtUp"),
  reconcileErrorFallback: t("trips.offlineManifestManager.reconcileErrorFallback"),
  reconcileSignIn: t("trips.offlineManifestManager.reconcileSignIn"),
  reconcilePaused: t("shared.offlineManifest.reconcile.syncPaused"),
  savingMessage: t("trips.offlineManifestManager.savingMessage"),
  saveErrorFallback: t("trips.offlineManifestManager.saveErrorFallback"),
  offlineWithSavedCopy: t("trips.offlineManifestManager.offlineWithSavedCopy"),
  offlineNoSavedCopy: t("trips.offlineManifestManager.offlineNoSavedCopy"),
};

const payload: OfflineManifestPayload = {
  shop: {
    slug: "blue-mantis",
    name: "Blue Mantis Divers",
    timezone: "America/New_York",
    emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
  },
  manifests: [
    {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: TRIP_ID,
        title: "Two-Tank Reef",
        startsAt: "2026-08-01T13:00:00.000Z",
        endsAt: "2026-08-01T16:30:00.000Z",
        plannedDives: 2,
      },
      checkpoint: "departure",
      crew: [],
      divers: [],
      summary: {
        totalDivers: 0,
        ready: 0,
        blocked: 0,
        boarded: 0,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 0,
        unaccountedFor: 0,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    },
  ],
};

function envelope(): OfflineManifestEnvelope {
  return {
    snapshot: {
      ...payload,
      version: 5,
      snapshotId: "snapshot-1",
      savedAt: "2026-08-01T09:00:00.000Z",
      expiresAt: "2026-08-15T09:00:00.000Z",
    },
    events: [],
    checklistEvents: [],
    arrivalEvents: [],
  };
}

beforeEach(() => {
  forgetSavedOfflineReads();
  resetManifestRereadForTests();
  vi.resetAllMocks();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: new Promise(() => {}),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
  vi.mocked(loadOfflineManifest).mockResolvedValue(envelope());
  vi.mocked(beginOfflineTenantVerificationRound).mockResolvedValue(1);
  vi.mocked(fetchOfflineManifestShopSlug).mockResolvedValue("blue-mantis");
  vi.mocked(fetchOfflineManifestIdentity).mockResolvedValue({ shopSlug: "blue-mantis" });
  vi.mocked(claimOfflineManifestSnapshot).mockResolvedValue(envelope().snapshot);
  vi.mocked(syncOfflineManifest).mockResolvedValue(null);
  vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
  vi.mocked(saveOfflineManifest).mockResolvedValue(envelope());
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
});

const signal = (on: boolean) =>
  Object.defineProperty(navigator, "onLine", { configurable: true, value: on });

function queued(...marks: OfflineManifestEnvelope["events"][number]["syncStatus"][]) {
  const held = envelope();
  held.events = marks.map((syncStatus, index) =>
    anOfflineRollCallEvent({ clientEventId: `mark-${index}`, tripId: TRIP_ID, syncStatus }),
  );
  return held;
}

const open = () =>
  renderHook(({ rows }) => useOfflineManifestSync(rows, t), { initialProps: { rows: payload } });

async function settledHook() {
  const hook = open();
  await waitFor(() => expect(hook.result.current.settled).toBe(true));
  await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
  await act(async () => {});
  router.refresh.mockClear();
  return hook;
}

describe("sending what waits, by who is signed in", () => {
  it.each([
    ["signed out", { signedOut: true as const, words: null }, words.reconcileSignIn],
    ["another shop", { shopSlug: "reef-runners" }, words.reconcileErrorFallback],
    ["no answer", null, words.reconcileErrorFallback],
  ])("sends nothing with %s", async (_case, identity, message) => {
    vi.mocked(fetchOfflineManifestIdentity).mockResolvedValue(identity);
    const { result } = open();
    await waitFor(() => expect(result.current.message).toBe(message));
    expect(syncOfflineManifest).not.toHaveBeenCalled();
  });

  it("leaves a new refusal to its own notice, and re-reads the page", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(saveOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(queued("rejected"));
    const { result } = open();
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(result.current.message).toBe("");
    expect(result.current.saved?.events[0]?.syncStatus).toBe("rejected");
  });
});

describe("what a send is worth saying", () => {
  const reconnect = async () => {
    signal(true);
    await act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
    await act(async () => {});
  };

  it("says nothing, and re-reads nothing, when it changed nothing", async () => {
    const held = queued("applied", "rejected");
    vi.mocked(loadOfflineManifest).mockResolvedValue(held);
    vi.mocked(saveOfflineManifest).mockResolvedValue(held);
    vi.mocked(syncOfflineManifest).mockResolvedValue(held);
    const { result } = open();
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.message).toBe("");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("re-reads the page once when the copy changed while its mark was being sent", async () => {
    const sending = Promise.withResolvers<OfflineManifestEnvelope>();
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(saveOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(syncOfflineManifest).mockReturnValue(sending.promise);
    const { result } = open();
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
    await act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {});
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("applied"));
    await act(async () => sending.resolve(queued("applied")));
    await waitFor(() => expect(result.current.saved?.events[0]?.syncStatus).toBe("applied"));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("says caught up once a mark made with no signal is sent", async () => {
    signal(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    const { result } = open();
    await waitFor(() => expect(result.current.message).toBe(words.offlineWithSavedCopy));
    vi.mocked(syncOfflineManifest).mockResolvedValue(queued("applied"));
    await reconnect();
    expect(result.current.message).toBe(words.reconcileCaughtUp);
  });

  it("never says caught up on a phone that held no mark", async () => {
    signal(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    const { result } = open();
    await waitFor(() => expect(result.current.message).toBe(words.offlineNoSavedCopy));
    vi.mocked(syncOfflineManifest).mockResolvedValue(envelope());
    await reconnect();
    expect(result.current.saved).not.toBeNull();
    expect(result.current.message).toBe(words.offlineNoSavedCopy);
  });

  it("still counts the waiting mark when a slower, older read of the phone comes in after it", async () => {
    signal(false);
    const slow = Promise.withResolvers<OfflineManifestEnvelope | null>();
    vi.mocked(loadOfflineManifest).mockReturnValueOnce(slow.promise);
    const { result } = open();
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    await act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.message).toBe(words.offlineWithSavedCopy));
    vi.mocked(loadOfflineManifest).mockReturnValue(new Promise(() => {}));
    await act(async () => slow.resolve(null));
    expect(result.current.message).toBe(words.offlineWithSavedCopy);
    vi.mocked(syncOfflineManifest).mockResolvedValue(queued("applied"));
    await reconnect();
    expect(result.current.message).toBe(words.reconcileCaughtUp);
  });

  it("opens in a browser that has no service worker", async () => {
    Reflect.deleteProperty(navigator, "serviceWorker");
    const { result } = open();
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.saved).not.toBeNull();
  });
});

describe("the phone's copy changing under the page", () => {
  const reread = async (held: OfflineManifestEnvelope | null) => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(held);
    await act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {});
  };

  it("says there is no copy once it is gone, and stops counting its marks", async () => {
    const hook = await settledHook();
    signal(false);
    await reread(queued("pending", "rejected"));
    expect(hook.result.current.message).toBe(words.offlineWithSavedCopy);
    await reread(null);
    expect(hook.result.current.message).toBe(words.offlineNoSavedCopy);
    signal(true);
    vi.mocked(syncOfflineManifest).mockResolvedValue(queued("rejected"));
    await act(async () => hook.result.current.refresh({ manual: false }));
    await waitFor(() => expect(hook.result.current.message).toBe(""));
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("takes back “caught up” when a new mark waits, and leaves other words alone", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(saveOfflineManifest).mockResolvedValue(queued("pending"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(queued("applied"));
    const { result } = open();
    await waitFor(() => expect(result.current.message).toBe(words.reconcileCaughtUp));
    await reread(queued("applied"));
    expect(result.current.message).toBe(words.reconcileCaughtUp);
    await reread(queued("applied", "pending"));
    expect(result.current.message).toBe("");
    vi.mocked(syncOfflineManifest).mockRejectedValue(new OfflineManifestError("sync_paused"));
    await act(async () => result.current.refresh({ manual: false }));
    await waitFor(() => expect(result.current.message).toBe(words.reconcilePaused));
    await reread(queued("applied", "pending"));
    expect(result.current.message).toBe(words.reconcilePaused);
  });
});

describe("saving the page's rows on this phone", () => {
  function heldSave() {
    const held = Promise.withResolvers<void>();
    vi.mocked(primeOfflineManifestShell).mockReturnValueOnce(held.promise);
    return held;
  }

  it("saves nothing under another shop's sign-in", async () => {
    vi.mocked(fetchOfflineManifestShopSlug).mockResolvedValue("reef-runners");
    vi.mocked(fetchOfflineManifestIdentity).mockReturnValue(new Promise(() => {}));
    const { result } = open();
    await waitFor(() => expect(result.current.message).toBe(words.saveErrorFallback));
    expect(claimOfflineManifestSnapshot).not.toHaveBeenCalled();
    expect(saveOfflineManifest).not.toHaveBeenCalled();
  });

  const foreign = () => {
    const held = envelope();
    held.snapshot.shop = { ...held.snapshot.shop, slug: "reef-runners" };
    return held;
  };
  it.each([
    ["keeps this shop's copy", envelope, ""],
    ["fails with no copy", () => null, words.saveErrorFallback],
    ["fails with another shop's copy", foreign, words.saveErrorFallback],
  ])("%s when signal drops as the save starts", async (_case, held, message) => {
    const start = heldSave();
    const { result } = open();
    await waitFor(() => expect(primeOfflineManifestShell).toHaveBeenCalled());
    signal(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(held());
    await act(async () => start.resolve());
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.message).toBe(message);
    expect(saveOfflineManifest).not.toHaveBeenCalled();
  });

  it("says the save failed when a stale read finds no copy on the phone", async () => {
    const { result, rerender } = await settledHook();
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    vi.mocked(claimOfflineManifestSnapshot).mockResolvedValue(OFFLINE_MANIFEST_STALE_READ);
    vi.mocked(fetchOfflineManifestIdentity).mockReturnValue(new Promise(() => {}));
    act(() => result.current.refresh({ manual: true }));
    rerender({ rows: { ...payload } });
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.message).toBe(words.saveErrorFallback);
  });

  it("never paints an older save over a copy that changed meanwhile", async () => {
    const saving = Promise.withResolvers<OfflineManifestEnvelope>();
    vi.mocked(saveOfflineManifest).mockReturnValue(saving.promise);
    const { result } = open();
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalled());
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    await act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.saved?.events).toHaveLength(1));
    await act(async () => saving.resolve(envelope()));
    expect(result.current.saved?.events).toHaveLength(1);
  });

  it("keeps the words of a read already saved here when its copy changed meanwhile", async () => {
    const readAt = { erasureEpoch: 1, snapshotRevision: 1 };
    const rows = { ...payload, readAt };
    const first = renderHook(() => useOfflineManifestSync(rows, t));
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(first.result.current.settled).toBe(true));
    first.unmount();

    vi.mocked(fetchOfflineManifestIdentity).mockReturnValue(new Promise(() => {}));
    const start = heldSave();
    const second = renderHook(() => useOfflineManifestSync(rows, t));
    await waitFor(() => expect(primeOfflineManifestShell).toHaveBeenCalledTimes(2));
    const slow = Promise.withResolvers<OfflineManifestEnvelope>();
    vi.mocked(loadOfflineManifest).mockReturnValueOnce(slow.promise);
    await act(async () => start.resolve());
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued("pending"));
    await act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {});
    await act(async () => slow.resolve(envelope()));
    expect(second.result.current.saved?.events).toHaveLength(1);
    expect(saveOfflineManifest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["one the crew asked for is not lost behind a quiet one", [true, false], true],
    ["quiet ones stay quiet", [false, false], false],
  ])("folds saves asked for meanwhile into one: %s", async (_case, asks, loud) => {
    const start = heldSave();
    const { result, rerender } = open();
    await waitFor(() => expect(primeOfflineManifestShell).toHaveBeenCalledTimes(1));
    const second = heldSave();
    for (const manual of asks) {
      act(() => result.current.refresh({ manual }));
      rerender({ rows: { ...payload } });
      await act(async () => {});
    }
    await act(async () => start.resolve());
    await waitFor(() => expect(primeOfflineManifestShell).toHaveBeenCalledTimes(2));
    expect(result.current.message).toBe(loud ? words.savingMessage : "");
    await act(async () => second.resolve());
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.busy).toBe(false);
    expect(primeOfflineManifestShell).toHaveBeenCalledTimes(2);
  });

  it("does nothing more once the page is closed", async () => {
    const read = Promise.withResolvers<OfflineManifestEnvelope | null>();
    vi.mocked(loadOfflineManifest).mockReturnValueOnce(read.promise);
    open().unmount();
    await act(async () => read.resolve(envelope()));
    expect(primeOfflineManifestShell).not.toHaveBeenCalled();

    const start = heldSave();
    const { unmount } = open();
    await waitFor(() => expect(primeOfflineManifestShell).toHaveBeenCalled());
    unmount();
    await act(async () => start.resolve());
    expect(syncOfflineManifest).not.toHaveBeenCalled();
  });
});
