// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadOfflineManifest,
  type OfflineManifestChangeSource,
  subscribeOfflineManifestChanges,
} from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import {
  createSelectedTripStorageState,
  useSelectedTripPurgeState,
  useSelectedTripStorage,
} from "./use-selected-trip-storage";
import { envelope, setOnline } from "./view-fixtures.test-support";

vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(),
}));

const load = vi.mocked(loadOfflineManifest);
const t = offlineManifestTranslator("en-US");
const saved = envelope("trip-1", "Two-Tank Reef");
const changed: { tell: (tripId: string, source: OfflineManifestChangeSource) => void } = {
  tell: () => {},
};
const LOCAL: OfflineManifestChangeSource = { origin: "same-document", reason: "record" };

let reads: PromiseWithResolvers<OfflineManifestEnvelope | null>[] = [];

function showPage(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount({ tripId = "trip-1", verifiedTenantRevision = 0 } = {}) {
  const props = {
    tripId,
    verifiedTenantRevision,
    tripPurgedRef: { current: false },
    storageStateRef: { current: createSelectedTripStorageState() },
    onEnvelope: vi.fn(),
    onReadStarted: vi.fn(),
    onOnline: vi.fn(),
    setMessage: vi.fn(),
    t,
    dispatchReading: vi.fn(),
    refreshDiscarded: vi.fn(),
  };
  const hook = renderHook(() => useSelectedTripStorage(props));
  return { ...props, ...hook };
}

const answer = (index: number, copy: OfflineManifestEnvelope | null = saved) =>
  act(async () => reads[index].resolve(copy));
const fail = (index: number) => act(async () => reads[index].reject(new Error("closed")));

async function opened() {
  const hook = mount();
  await answer(0);
  for (const spy of [hook.onEnvelope, hook.onOnline, hook.dispatchReading]) spy.mockClear();
  return hook;
}

beforeEach(() => {
  reads = [];
  load.mockImplementation(() => {
    const read = Promise.withResolvers<OfflineManifestEnvelope | null>();
    reads.push(read);
    return read.promise;
  });
  vi.mocked(subscribeOfflineManifestChanges).mockImplementation((listener) => {
    changed.tell = listener;
    return () => {};
  });
  setOnline(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("a phone picked up again", () => {
  it.each([
    ["shown again with signal", () => showPage("visible"), true, 1, 1],
    ["shown again without signal", () => showPage("visible"), false, 1, 0],
    ["put away", () => showPage("hidden"), true, 0, 0],
    ["focused with signal", () => window.dispatchEvent(new Event("focus")), true, 1, 1],
    ["focused without signal", () => window.dispatchEvent(new Event("focus")), false, 1, 0],
  ])("%s", async (_case, wake, online, rereads, syncs) => {
    const hook = await opened();
    setOnline(online);
    await act(async () => wake());
    expect(reads).toHaveLength(1 + rereads);
    expect(hook.onOnline).toHaveBeenCalledTimes(syncs);
  });
});

describe("a saved copy that changes", () => {
  it("reads again for this trip only", async () => {
    await opened();
    act(() => changed.tell("trip-2", LOCAL));
    expect(reads).toHaveLength(1);
    act(() => changed.tell("trip-1", LOCAL));
    expect(reads).toHaveLength(2);
  });

  it("settles without painting when the copy was purged while it was read", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    hook.tripPurgedRef.current = true;
    await answer(1);
    expect(hook.onEnvelope).not.toHaveBeenCalled();
    expect(hook.dispatchReading).toHaveBeenCalledExactlyOnceWith("opened");
  });

  it("calls a purged copy gone, never unreadable", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    hook.tripPurgedRef.current = true;
    await fail(1);
    expect(hook.dispatchReading).toHaveBeenCalledExactlyOnceWith("opened");
    expect(hook.setMessage).not.toHaveBeenCalled();
  });

  it("ignores the failure of a read a newer one replaced", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    act(() => changed.tell("trip-1", LOCAL));
    await fail(1);
    expect(hook.dispatchReading).not.toHaveBeenCalled();
    await answer(2);
    expect(hook.onEnvelope).toHaveBeenCalledExactlyOnceWith(saved);
  });
});

describe("a mark another tab saved", () => {
  const holding = (...ids: string[]) =>
    envelope("trip-1", "Two-Tank Reef", {
      events: ids.map((clientEventId) => anOfflineRollCallEvent({ clientEventId })),
    });

  it.each([
    ["a new copy", "snapshot", ["a"], ["a"], 1],
    ["a mark", "record", ["a"], ["a"], 1],
    ["a send that settled one of two", "sync", ["a", "b"], ["b"], 1],
    ["a send that found one more", "sync", ["a"], ["a", "b"], 1],
    ["a send that changed nothing", "sync", ["a"], ["a"], 0],
    ["an older tab's word of a new mark", "unknown", ["a"], ["a", "b"], 1],
    ["an older tab's word of nothing new", "unknown", ["a"], ["a"], 0],
    ["an older tab's word of one fewer", "unknown", ["a", "b"], ["b"], 0],
    ["a mark, with nothing left waiting", "record", ["a"], [], 0],
  ] as const)("is sent or left: %s", async (_case, reason, before, after, syncs) => {
    const hook = mount();
    await answer(0, holding(...before));
    hook.onOnline.mockClear();
    act(() => changed.tell("trip-1", { origin: "other-context-broadcast", reason }));
    await answer(1, holding(...after));
    expect(hook.onOnline).toHaveBeenCalledTimes(syncs);
  });

  it("is not sent again when this tab saved it, or without a copy", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    await answer(1, holding("a"));
    act(() => changed.tell("trip-1", { origin: "other-context-broadcast", reason: "record" }));
    await answer(2, null);
    expect(hook.onOnline).not.toHaveBeenCalled();
  });
});

describe("a read a newer one replaced", () => {
  it("is dropped, whether it answers late or fails", async () => {
    const hook = await opened();
    const focus = () => act(() => window.dispatchEvent(new Event("focus")));
    await focus();
    await focus();
    await focus();
    await answer(1, envelope("trip-1", "Older"));
    await fail(2);
    expect(hook.onEnvelope).not.toHaveBeenCalled();
    expect(hook.dispatchReading).not.toHaveBeenCalled();
    await answer(3);
    expect(hook.onEnvelope).toHaveBeenCalledExactlyOnceWith(saved);
    expect(hook.dispatchReading).toHaveBeenCalledExactlyOnceWith("opened");
  });

  it("is dropped when it was the first", async () => {
    const hook = mount();
    act(() => changed.tell("trip-1", LOCAL));
    await answer(0, envelope("trip-1", "Older"));
    expect(hook.onEnvelope).not.toHaveBeenCalled();
    expect(reads).toHaveLength(2);
  });
});

it("says the copy cannot be read when reading it again fails", async () => {
  const hook = await opened();
  act(() => changed.tell("trip-1", LOCAL));
  await fail(1);
  expect(hook.dispatchReading).toHaveBeenCalledExactlyOnceWith("failed");
  expect(hook.setMessage).toHaveBeenLastCalledWith(
    t("shared.offlineManifest.reconcile.singleLoadError"),
  );
});

it("reads and follows nothing while no trip is open", () => {
  mount({ tripId: "" });
  window.dispatchEvent(new Event("focus"));
  expect(reads).toHaveLength(0);
  expect(subscribeOfflineManifestChanges).not.toHaveBeenCalled();
});

it("settles a purged trip with nothing left to say", () => {
  const setMessage = vi.fn();
  const dispatchReading = vi.fn();
  const { result } = renderHook(() => useSelectedTripPurgeState(setMessage, dispatchReading));
  expect(result.current.tripPurgedRef.current).toBe(false);
  result.current.onTripPurged();
  expect(result.current.tripPurgedRef.current).toBe(true);
  expect(dispatchReading).toHaveBeenCalledExactlyOnceWith("opened");
  expect(setMessage).toHaveBeenCalledExactlyOnceWith("");
});

describe("the first read", () => {
  it("takes back an earlier failure as soon as a shop is confirmed", async () => {
    const hook = mount({ verifiedTenantRevision: 1 });
    expect(hook.dispatchReading.mock.calls).toEqual([["retrying"]]);
    await answer(0);
    expect(hook.dispatchReading.mock.calls).toEqual([["retrying"], ["retrying"], ["settled"]]);
  });

  it("takes back a failure once it answers, and not before a shop is confirmed", async () => {
    const hook = mount();
    expect(hook.dispatchReading).not.toHaveBeenCalled();
    await answer(0);
    expect(hook.dispatchReading.mock.calls).toEqual([["retrying"], ["settled"]]);
  });

  it("shows nothing when it answers after the trip is closed, purged or not", async () => {
    const hook = mount();
    hook.unmount();
    hook.tripPurgedRef.current = true;
    await answer(0);
    expect(hook.onEnvelope).not.toHaveBeenCalled();
  });

  it("starts over when a write landed while it ran", async () => {
    const hook = mount();
    hook.storageStateRef.current.changeRevision += 1;
    await answer(0);
    expect(hook.onEnvelope).not.toHaveBeenCalled();
    await answer(1);
    expect(hook.onEnvelope).toHaveBeenCalledExactlyOnceWith(saved);
  });

  it("calls a purged copy gone when it fails", async () => {
    const hook = mount();
    hook.tripPurgedRef.current = true;
    await fail(0);
    expect(hook.dispatchReading.mock.calls).toEqual([["retrying"], ["settled"]]);
    expect(hook.setMessage).not.toHaveBeenCalled();
  });

  it("says nothing when it fails after the trip is closed", async () => {
    const hook = mount();
    hook.unmount();
    await fail(0);
    expect(hook.dispatchReading).not.toHaveBeenCalled();
    expect(hook.refreshDiscarded).not.toHaveBeenCalled();
  });
});

it("leaves another trip's reload in place when this one closes", () => {
  const own = mount();
  own.unmount();
  own.storageStateRef.current.reload();
  expect(reads).toHaveLength(1);

  const replaced = mount();
  const other = vi.fn();
  replaced.storageStateRef.current.reload = other;
  replaced.unmount();
  expect(replaced.storageStateRef.current.reload).toBe(other);
});
