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
import {
  createSelectedTripStorageState,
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

/** Each read of the store, held open until the test answers it. */
let reads: PromiseWithResolvers<OfflineManifestEnvelope | null>[] = [];

function showPage(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount() {
  const props = {
    tripId: "trip-1",
    verifiedTenantRevision: 0,
    tripPurgedRef: { current: false },
    storageStateRef: { current: createSelectedTripStorageState() },
    onEnvelope: vi.fn(),
    onReadStarted: vi.fn(),
    onOnline: vi.fn(),
    setMessage: vi.fn(),
    t,
    setStoreRead: vi.fn(),
    setStoreReadFailed: vi.fn(),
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
  for (const spy of [hook.onEnvelope, hook.onOnline, hook.setStoreRead, hook.setStoreReadFailed])
    spy.mockClear();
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
    expect(hook.setStoreRead).toHaveBeenCalledWith(true);
    expect(hook.setStoreReadFailed).toHaveBeenCalledWith(false);
  });

  it("calls a purged copy gone, never unreadable", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    hook.tripPurgedRef.current = true;
    await fail(1);
    expect(hook.setStoreReadFailed).toHaveBeenCalledExactlyOnceWith(false);
    expect(hook.setMessage).not.toHaveBeenCalled();
  });

  it("ignores the failure of a read a newer one replaced", async () => {
    const hook = await opened();
    act(() => changed.tell("trip-1", LOCAL));
    act(() => changed.tell("trip-1", LOCAL));
    await fail(1);
    expect(hook.setStoreReadFailed).not.toHaveBeenCalled();
    await answer(2);
    expect(hook.onEnvelope).toHaveBeenCalledExactlyOnceWith(saved);
  });
});

describe("the first read", () => {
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
    expect(hook.setStoreReadFailed).toHaveBeenCalledExactlyOnceWith(false);
    expect(hook.setMessage).not.toHaveBeenCalled();
  });

  it("says nothing when it fails after the trip is closed", async () => {
    const hook = mount();
    hook.unmount();
    await fail(0);
    expect(hook.setStoreReadFailed).not.toHaveBeenCalled();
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
