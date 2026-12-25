// @vitest-environment jsdom

import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManifestRosterFreshness } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/ManifestRosterFreshness";
import { readManifestHistoryCookie } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/manifest-history-cookie";
import {
  manifestStaleGeneration,
  markManifestRosterCommitted,
  __resetForTests as resetManifestRereadForTests,
  subscribeManifestReread,
} from "@/components/manifest-stale-generation";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  OfflineManifestError,
  primeOfflineManifestShell,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { fetchOfflineManifestShopSlug } from "@/lib/boarding/offline-manifest-identity";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { router } from "@/test/client-navigation";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import {
  __resetForTests as forgetSavedOfflineReads,
  type OfflineManifestSyncCopy,
  useOfflineManifestSync,
} from "./use-offline-manifest-sync";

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

vi.mock("@/lib/boarding/offline-manifest-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/boarding/offline-manifest-identity")>();
  const fetchOfflineManifestShopSlug = vi.fn().mockResolvedValue("blue-mantis");
  return {
    ...actual,
    fetchOfflineManifestShopSlug,
    // The live sync reads the whole identity; it answers whatever shop the
    // test's slug mock says, so one mock drives both.
    fetchOfflineManifestIdentity: async () => {
      const shopSlug = await fetchOfflineManifestShopSlug();
      return shopSlug ? { shopSlug } : null;
    },
  };
});

const TRIP_ID = "11111111-1111-1111-1111-111111111111";

const copy: OfflineManifestSyncCopy = {
  checkingDevice: "checking",
  reconcilePendingOne: "one pending",
  reconcilePendingOther: "{count} pending",
  reconcileCaughtUp: "caught up",
  reconcileErrorFallback: "could not reach",
  reconcileSignIn: "signed out; sign in again",
  reconcilePaused: "sync paused",
  savingMessage: "saving",
  saveErrorFallback: "save failed",
  offlineWithSavedCopy: "offline with copy",
  offlineNoSavedCopy: "offline no copy",
  refreshNoSignal: "no signal",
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
  // A browser with service workers but none registered for this page (a
  // private window, a refused registration): `ready` never settles. Asking
  // Background Sync to take over must not hold the page's own queue on it.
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
  vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
  vi.mocked(saveOfflineManifest).mockResolvedValue(envelope());
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
});

describe("repeated stale roster reads", () => {
  const SNAPSHOT_URL = `/api/offline-manifests/${TRIP_ID}/snapshot`;
  const pagePayload: OfflineManifestPayload = {
    ...payload,
    readAt: { erasureEpoch: 4, snapshotRevision: 9, coherentSchedule: true },
  };
  const reread: OfflineManifestPayload = {
    ...payload,
    readAt: { erasureEpoch: 4, snapshotRevision: 10, coherentSchedule: true },
  };
  const stale = () => Response.json({ error: "snapshot_superseded" }, { status: 409 });
  const issued = () =>
    Response.json({
      snapshotId: "55555555-5555-4555-8555-555555555555",
      erasureEpochToken: "4.10.signed",
    });
  function renderPage(initial: OfflineManifestPayload) {
    return renderHook(({ page }) => useOfflineManifestSync(page, copy), {
      initialProps: { page: initial },
    });
  }
  let releaseRereadOwner: (() => void) | undefined;
  afterEach(() => {
    releaseRereadOwner?.();
    releaseRereadOwner = undefined;
  });
  function mountRereadOwner() {
    releaseRereadOwner = subscribeManifestReread(TRIP_ID, () => {
      router.refresh();
      return true;
    });
  }

  it("claims a newly read schedule even when the epoch and revision are unchanged", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => issued());
    vi.stubGlobal("fetch", fetchMock);
    const first = renderPage(pagePayload);
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(1));
    first.unmount();
    const changed = [{ startsAt: "2035-04-11T12:00:00.000Z", endsAt: "2035-04-11T16:00:00.000Z" }];
    renderPage({ ...pagePayload, rollCallMeetingDays: changed });
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(2));
    const claims = fetchMock.mock.calls.filter(([url]) => url === SNAPSHOT_URL);
    expect(claims).toHaveLength(2);
    expect(JSON.parse(String(claims[1]?.[1]?.body)).schedule.meetingWindows).toEqual(changed);
  });

  it("bounds consecutive stale-claim rereads", async () => {
    mountRereadOwner();
    const generation = manifestStaleGeneration(TRIP_ID);
    const fetchMock = vi.fn(async () => stale());
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = renderPage(pagePayload);
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));

    // Two consecutive refusals each need a new read; a third stays bounded.
    rerender({ page: reread });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    rerender({
      page: {
        ...payload,
        readAt: { erasureEpoch: 4, snapshotRevision: 11, coherentSchedule: true },
      },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(router.refresh).toHaveBeenCalledTimes(2);
    expect(manifestStaleGeneration(TRIP_ID)).toBe(generation + 3);
    expect(saveOfflineManifest).not.toHaveBeenCalled();
  });

  it("requests a fresh read after two stale claims before accepting a newer claim", async () => {
    mountRereadOwner();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(stale())
      .mockResolvedValueOnce(stale())
      .mockResolvedValueOnce(issued());
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = renderPage(pagePayload);
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    rerender({ page: reread });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    rerender({
      page: {
        ...payload,
        readAt: { erasureEpoch: 4, snapshotRevision: 11, coherentSchedule: true },
      },
    });
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(1));
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("confirms only the committed read after two refusals cancel an older verifier", async () => {
    let resolveOld!: (response: Response) => void;
    let snapshotCalls = 0;
    let verifyCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === SNAPSHOT_URL) return ++snapshotCalls <= 2 ? stale() : issued();
        if (url.includes("roster-confirmation")) {
          verifyCalls += 1;
          if (verifyCalls === 1)
            return new Promise<Response>((resolve) => {
              resolveOld = resolve;
            });
        }
        return new Response(null, { status: 204 });
      }),
    );
    const status = { unconfirmed: "Not checked", confirmed: "Checked" };
    const freshnessView = (id: string, token?: string) => (
      <ManifestRosterFreshness
        historyScope="scope-one"
        readCompletedAt={1_794_581_040_000}
        readCompletedLabel="read completed"
        tripId={TRIP_ID}
        renderId={id}
        renderToken={token}
        renderProof={token ? "proof" : undefined}
        requireCommit
        copy={status}
      />
    );
    const freshness = render(freshnessView("initial"));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    const page = renderPage(pagePayload);
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    const secondToken = readManifestHistoryCookie(document.cookie, TRIP_ID);
    expect(secondToken).toBeTruthy();
    freshness.rerender(freshnessView("second", secondToken));
    await waitFor(() => expect(verifyCalls).toBe(1));
    page.rerender({ page: reread });
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(3));
    const thirdToken = readManifestHistoryCookie(document.cookie, TRIP_ID);
    if (!thirdToken) throw new Error("third read did not request a challenge");
    expect(thirdToken).not.toBe(secondToken);
    await act(async () => resolveOld(new Response(null, { status: 204 })));
    expect(screen.queryByText(status.confirmed)).toBeNull();
    freshness.rerender(freshnessView("third", thirdToken));
    let unmark = () => {};
    act(() => {
      unmark = markManifestRosterCommitted(TRIP_ID, "third", thirdToken, "departure");
    });
    await waitFor(() => expect(screen.getByText(status.confirmed)).toBeVisible());
    unmark();
  });

  it("rereads once more when a claim is accepted after the reread budget ran out", async () => {
    let snapshotCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === SNAPSHOT_URL) return ++snapshotCalls <= 3 ? stale() : issued();
        return new Response(null, { status: 204 });
      }),
    );
    const status = { unconfirmed: "Not checked", confirmed: "Checked" };
    const freshnessView = (id: string, token?: string) => (
      <ManifestRosterFreshness
        historyScope="scope-one"
        readCompletedAt={1_794_581_040_000}
        readCompletedLabel="read completed"
        tripId={TRIP_ID}
        renderId={id}
        renderToken={token}
        renderProof={token ? "proof" : undefined}
        requireCommit
        copy={status}
      />
    );
    const readAt = (snapshotRevision: number): OfflineManifestPayload => ({
      ...payload,
      readAt: { erasureEpoch: 4, snapshotRevision, coherentSchedule: true },
    });
    const freshness = render(freshnessView("initial"));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    const page = renderPage(readAt(9));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    page.rerender({ page: readAt(10) });
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(3));
    page.rerender({ page: readAt(11) });
    await waitFor(() => expect(snapshotCalls).toBe(3));
    await waitFor(() => expect(manifestStaleGeneration(TRIP_ID)).toBe(3));
    expect(router.refresh).toHaveBeenCalledTimes(3);

    page.rerender({ page: { ...payload, readAt: undefined } });
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(1));
    expect(router.refresh).toHaveBeenCalledTimes(3);

    page.rerender({ page: readAt(12) });
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(4));
    const token = readManifestHistoryCookie(document.cookie, TRIP_ID);
    if (!token) throw new Error("the accepted claim did not request a challenge");
    freshness.rerender(freshnessView("fresh", token));
    let unmark = () => {};
    act(() => {
      unmark = markManifestRosterCommitted(TRIP_ID, "fresh", token, "departure");
    });
    await waitFor(() => expect(screen.getByText(status.confirmed)).toBeVisible());

    page.rerender({ page: readAt(13) });
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalledTimes(3));
    expect(router.refresh).toHaveBeenCalledTimes(4);
    unmark();
  });

  it("stays unconfirmed after exhausting the reread budget and recovers on reconnect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === SNAPSHOT_URL ? stale() : new Response(null, { status: 204 }),
      ),
    );
    const status = { unconfirmed: "Not checked", confirmed: "Checked" };
    const freshnessView = (id: string, token?: string) => (
      <ManifestRosterFreshness
        historyScope="scope-one"
        readCompletedAt={1_794_581_040_000}
        readCompletedLabel="read completed"
        tripId={TRIP_ID}
        renderId={id}
        renderToken={token}
        renderProof={token ? "proof" : undefined}
        requireCommit
        copy={status}
      />
    );
    const freshness = render(freshnessView("initial"));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    const page = renderPage(pagePayload);
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    page.rerender({ page: reread });
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(3));
    page.rerender({
      page: {
        ...payload,
        readAt: { erasureEpoch: 4, snapshotRevision: 11, coherentSchedule: true },
      },
    });
    await waitFor(() => expect(manifestStaleGeneration(TRIP_ID)).toBeGreaterThanOrEqual(3));
    expect(router.refresh).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(status.confirmed)).toBeNull();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    act(() => window.dispatchEvent(new Event("offline")));
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(4));
    const token = readManifestHistoryCookie(document.cookie, TRIP_ID);
    if (!token) throw new Error("reconnect did not request a challenge");
    freshness.rerender(freshnessView("reconnected", token));
    let unmark = () => {};
    act(() => {
      unmark = markManifestRosterCommitted(TRIP_ID, "reconnected", token, "departure");
    });
    await waitFor(() => expect(screen.getByText(status.confirmed)).toBeVisible());
    unmark();
  });
});

describe("useOfflineManifestSync when a save is refused", () => {
  it("says nothing when a newer verification round took the write", async () => {
    vi.mocked(saveOfflineManifest).mockRejectedValue(new OfflineManifestError("round_superseded"));
    const { result } = renderHook(() => useOfflineManifestSync(payload, copy));
    await waitFor(() => expect(saveOfflineManifest).toHaveBeenCalled());
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.message).toBe("");
  });

  it("never shows a refusal's code as words", async () => {
    vi.mocked(saveOfflineManifest).mockRejectedValue(new OfflineManifestError("not_allowed"));
    const { result } = renderHook(() => useOfflineManifestSync(payload, copy));
    await waitFor(() => expect(result.current.message).toBe("save failed"));
  });

  it("never shows a storage error's own text", async () => {
    vi.mocked(saveOfflineManifest).mockRejectedValue(new Error("QuotaExceededError: disk"));
    const { result } = renderHook(() => useOfflineManifestSync(payload, copy));
    await waitFor(() => expect(result.current.message).toBe("save failed"));
  });
});

describe("what makes the open manifest ask the server again", () => {
  const settledHook = async () => {
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    const hook = renderHook(() => useOfflineManifestSync(payload, copy));
    await waitFor(() => expect(hook.result.current.settled).toBe(true));
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
    router.refresh.mockClear();
    return hook;
  };
  const goOffline = () =>
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });

  it("follows the service worker's word about this trip, and no other message", async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        ready: new Promise(() => {}),
        addEventListener: worker.addEventListener.bind(worker),
        removeEventListener: worker.removeEventListener.bind(worker),
      },
    });
    await settledHook();
    const say = (data: unknown) =>
      act(() => {
        worker.dispatchEvent(new MessageEvent("message", { data }));
      });
    say({ type: "SOMETHING_ELSE", tripId: TRIP_ID });
    say({ type: "MANIFEST_CHANGED", tripId: "another-trip" });
    expect(router.refresh).not.toHaveBeenCalled();
    say({ type: "MANIFEST_CHANGED", tripId: TRIP_ID });
    expect(router.refresh).toHaveBeenCalledTimes(1);
    say({ type: "MANIFEST_CHANGED" });
    expect(router.refresh).toHaveBeenCalledTimes(2);
    goOffline();
    say({ type: "MANIFEST_CHANGED", tripId: TRIP_ID });
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("follows the live event stream while online and closes it when the page goes", async () => {
    const streams: { url: string; closed: boolean; events: EventTarget }[] = [];
    class TestStream extends EventTarget {
      private readonly entry: (typeof streams)[number];
      constructor(url: string) {
        super();
        this.entry = { url, closed: false, events: this };
        streams.push(this.entry);
      }
      close() {
        this.entry.closed = true;
      }
    }
    vi.stubGlobal("EventSource", TestStream);
    const { unmount } = await settledHook();
    expect(streams.at(-1)?.url).toBe(`/api/trips/${TRIP_ID}/manifest-events`);
    const push = () =>
      act(() => streams.at(-1)?.events.dispatchEvent(new Event("manifest-changed")));
    push();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    goOffline();
    push();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    unmount();
    expect(streams.every((stream) => stream.closed)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("asks when the crew comes back to the page, and not while it is hidden or offline", async () => {
    await settledHook();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const change = () => act(() => document.dispatchEvent(new Event("visibilitychange")));
    change();
    expect(router.refresh).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    change();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    goOffline();
    change();
    act(() => window.dispatchEvent(new Event("online")));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });

  it("asks on its timer, and lets the timer pass while offline", async () => {
    const timers = vi.spyOn(globalThis, "setInterval");
    await settledHook();
    const ticks = timers.mock.calls
      .filter(([, delay]) => delay === 5 * 60 * 1000)
      .map(([tick]) => tick)
      .filter((tick) => typeof tick === "function");
    expect(ticks.length).toBeGreaterThan(0);
    act(() => ticks.at(-1)?.());
    expect(router.refresh).toHaveBeenCalledTimes(1);
    goOffline();
    act(() => ticks.at(-1)?.());
    expect(router.refresh).toHaveBeenCalledTimes(1);
    timers.mockRestore();
  });

  it("says there is no signal when a refresh is pressed offline, and stays quiet on its own", async () => {
    const { result } = await settledHook();
    goOffline();
    act(() => result.current.refresh({ manual: false }));
    expect(result.current.message).not.toBe("no signal");
    act(() => result.current.refresh({ manual: true }));
    expect(result.current.message).toBe("no signal");
    expect(result.current.busy).toBe(false);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("says there is no copy on this phone when it opens offline without one", async () => {
    goOffline();
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    const { result } = renderHook(() => useOfflineManifestSync(payload, copy));
    await waitFor(() => expect(result.current.message).toBe("offline no copy"));
    expect(result.current.saved).toBeNull();
  });

  it("does nothing for a payload that names no trip", async () => {
    const empty = { ...payload, manifests: [] };
    const { result } = renderHook(() => useOfflineManifestSync(empty, copy));
    await act(async () => result.current.refresh({ manual: false }));
    expect(result.current.tripId).toBe("");
    expect(syncOfflineManifest).not.toHaveBeenCalled();
    expect(saveOfflineManifest).not.toHaveBeenCalled();
  });
});
