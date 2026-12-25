// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadOfflineManifest,
  type OfflineManifestChangeSource,
  subscribeOfflineManifestChanges,
} from "@/features/boarding/offline";
import { savedCopy } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { useOfflineManifestSaved } from "./use-offline-manifest-saved";

vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(),
}));

const load = vi.mocked(loadOfflineManifest);
const subscribe = vi.mocked(subscribeOfflineManifestChanges);
let broadcast: (tripId: string, source: OfflineManifestChangeSource) => void = () => {};
const unsubscribe = vi.fn();

function copyFor(tripId: string, title = "Two-Tank Reef"): OfflineManifestEnvelope {
  const envelope = savedCopy();
  const trip = envelope.snapshot.manifests[0]?.trip;
  if (!trip) throw new Error("fixture missing trip");
  trip.id = tripId;
  trip.title = title;
  return envelope;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function mount(tripId = "trip-1") {
  const onReload = vi.fn();
  const hook = renderHook(({ id }) => useOfflineManifestSaved(id, onReload), {
    initialProps: { id: tripId },
  });
  return { ...hook, onReload };
}

const fromOtherTab = (reason: OfflineManifestChangeSource["reason"]) =>
  ({ origin: "other-context-broadcast", reason }) as const;

/** Lets the store's answer and the hook's `.then` run. */
const settle = () => act(async () => {});

beforeEach(() => {
  load.mockReset().mockResolvedValue(null);
  unsubscribe.mockReset();
  subscribe.mockReset().mockImplementation((listener) => {
    broadcast = listener;
    return unsubscribe;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useOfflineManifestSaved on opening", () => {
  it("reads this phone's copy at once when no screen around it does", async () => {
    const mine = copyFor("trip-1");
    load.mockResolvedValue(mine);
    const { result } = renderHook(() => useOfflineManifestSaved("trip-1", vi.fn(), true));
    await settle();
    expect(result.current.saved).toBe(mine);
  });

  it("leaves the first read to the screen that manages the copy", async () => {
    mount();
    await settle();
    expect(load).not.toHaveBeenCalled();
  });
});

it("keeps one copy of the next trip across redraws", () => {
  const { result, rerender } = mount("trip-1");
  rerender({ id: "trip-2" });
  const { savedRevision, setSaved } = result.current;
  rerender({ id: "trip-2" });
  expect(result.current.savedRevision).toBe(savedRevision);
  expect(result.current.setSaved).toBe(setSaved);
});

describe("useOfflineManifestSaved's own writes", () => {
  it("shows a copy of this trip and refuses another trip's", () => {
    const { result } = mount();
    const mine = copyFor("trip-1");
    let accepted: boolean | undefined;
    act(() => {
      accepted = result.current.setSaved(copyFor("trip-2"));
    });
    expect(accepted).toBe(false);
    expect(result.current.saved).toBeNull();
    act(() => {
      accepted = result.current.setSaved(mine);
    });
    expect(accepted).toBe(true);
    expect(result.current.saved).toBe(mine);
    act(() => {
      accepted = result.current.setSaved(null);
    });
    expect(accepted).toBe(true);
    expect(result.current.saved).toBeNull();
  });

  it("refuses a write made against an older revision, and reads the store again", async () => {
    load.mockResolvedValue(copyFor("trip-1", "From the store"));
    const { result, onReload } = mount();
    const before = result.current.savedRevision.current;
    act(() => {
      result.current.setSaved(copyFor("trip-1", "First"));
    });
    let accepted: boolean | undefined;
    act(() => {
      accepted = result.current.setSaved(copyFor("trip-1", "Stale"), before);
    });
    expect(accepted).toBe(false);
    expect(load).toHaveBeenCalledWith("trip-1");
    await settle();
    expect(onReload).toHaveBeenCalledWith(copyFor("trip-1", "From the store"), false);
    act(() => {
      accepted = result.current.setSaved(
        copyFor("trip-1", "Current"),
        result.current.savedRevision.current,
      );
    });
    expect(accepted).toBe(true);
  });

  it("refuses a write for the trip it was made for once the view moved to another", () => {
    const { result, rerender } = mount();
    const oldSetSaved = result.current.setSaved;
    act(() => {
      result.current.setSaved(copyFor("trip-1"));
    });
    rerender({ id: "trip-2" });
    expect(result.current.saved).toBeNull();
    let accepted: boolean | undefined;
    act(() => {
      accepted = oldSetSaved(copyFor("trip-1"));
    });
    expect(accepted).toBe(false);
  });
});

describe("useOfflineManifestSaved's reads", () => {
  it("rereads when another tab synced this trip, and says the sync came from elsewhere once", async () => {
    const first = copyFor("trip-1", "Synced");
    const second = copyFor("trip-1", "Recorded");
    load.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { result, onReload } = mount();
    act(() => broadcast("trip-1", fromOtherTab("sync")));
    await settle();
    expect(onReload).toHaveBeenLastCalledWith(first, true);
    expect(result.current.saved).toBe(first);
    act(() => broadcast("trip-1", fromOtherTab("record")));
    await settle();
    expect(onReload).toHaveBeenLastCalledWith(second, false);
  });

  it("ignores its own writes and other trips", () => {
    mount();
    broadcast("trip-2", fromOtherTab("sync"));
    broadcast("trip-1", { origin: "same-document", reason: "record" });
    broadcast("trip-1", { origin: "same-context-broadcast", reason: "record" });
    expect(load).not.toHaveBeenCalled();
  });

  it("rereads on focus and when the page comes back into view, never while it is hidden", async () => {
    load.mockResolvedValue(copyFor("trip-1"));
    const { onReload } = mount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(load).toHaveBeenCalledTimes(1);
    await settle();
    expect(onReload).toHaveBeenCalledWith(copyFor("trip-1"), false);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(load).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("drops an older read that answers after a newer one", async () => {
    const older = deferred<OfflineManifestEnvelope | null>();
    const newer = deferred<OfflineManifestEnvelope | null>();
    load.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result, onReload } = mount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    newer.resolve(copyFor("trip-1", "Newer"));
    await settle();
    older.resolve(copyFor("trip-1", "Older"));
    await settle();
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(result.current.saved?.snapshot.manifests[0]?.trip.title).toBe("Newer");
  });

  it("reads again when this tab wrote while a read was out", async () => {
    const out = deferred<OfflineManifestEnvelope | null>();
    load.mockReturnValueOnce(out.promise).mockResolvedValueOnce(copyFor("trip-1", "Fresh"));
    const { result, onReload } = mount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    act(() => {
      result.current.setSaved(copyFor("trip-1", "Written here"));
    });
    out.resolve(copyFor("trip-1", "Stale"));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onReload).toHaveBeenCalledWith(copyFor("trip-1", "Fresh"), false);
  });

  it("tells nobody of a read that belongs to another trip", async () => {
    load.mockResolvedValue(copyFor("trip-2"));
    const { result, onReload } = mount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(onReload).not.toHaveBeenCalled();
    expect(result.current.saved).toBeNull();
  });

  it("stops listening and drops a read still out once the card closes", async () => {
    const out = deferred<OfflineManifestEnvelope | null>();
    load.mockReturnValueOnce(out.promise);
    const { result, onReload, unmount } = mount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    const setSaved = result.current.setSaved;
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    out.resolve(copyFor("trip-1"));
    await settle();
    expect(onReload).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    setSaved(copyFor("trip-1"), Symbol());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("listens for nothing with no trip", () => {
    mount("");
    expect(subscribe).not.toHaveBeenCalled();
  });
});
