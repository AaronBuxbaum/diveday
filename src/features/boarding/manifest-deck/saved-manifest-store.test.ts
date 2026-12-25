// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import { envelope } from "@/features/boarding/offline-manifest/view-fixtures.test-support";
import { savedManifestStore } from "./saved-manifest-store";

vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(),
}));

const load = vi.mocked(loadOfflineManifest);

beforeEach(() => {
  load.mockReset().mockResolvedValue(null);
  vi.mocked(subscribeOfflineManifestChanges).mockReturnValue(() => {});
});

function storeFor(tripId: string, standsAlone = false) {
  const onReload = vi.fn();
  return { store: savedManifestStore(tripId, standsAlone, { current: onReload }), onReload };
}

it("refuses another trip's copy and keeps this trip's", () => {
  const { store } = storeFor("trip-1");
  const mine = envelope("trip-1", "Two-Tank Reef");
  expect(store.write(mine)).toBe(true);
  expect(store.write(envelope("trip-2", "Night Dive"))).toBe(false);
  expect(store.read()).toBe(mine);
});

it("forgets the copy when told there is none", () => {
  const { store } = storeFor("trip-1");
  store.write(envelope("trip-1", "Two-Tank Reef"));
  expect(store.write(null)).toBe(true);
  expect(store.read()).toBeNull();
});

it("tells the screen of each write until the screen leaves", () => {
  const { store } = storeFor("trip-1");
  const onChange = vi.fn();
  const leave = store.subscribe(onChange);
  store.write(envelope("trip-1", "Two-Tank Reef"));
  expect(onChange).toHaveBeenCalledTimes(1);
  leave();
  store.write(null);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it("refuses a write made against an older copy, and reads the phone's again", async () => {
  const { store, onReload } = storeFor("trip-1");
  const latest = envelope("trip-1", "Two-Tank Reef");
  load.mockResolvedValue(latest);
  store.subscribe(() => {});
  const before = store.revision.current;
  store.write(null);
  expect(store.write(envelope("trip-1", "Older"), before)).toBe(false);
  await vi.waitFor(() => expect(onReload).toHaveBeenCalledWith(latest, false));
  expect(store.read()).toBe(latest);
});

it("watches nothing while no trip is open", () => {
  vi.mocked(subscribeOfflineManifestChanges).mockClear();
  const { store } = storeFor("");
  const leave = store.subscribe(() => {});
  expect(leave).toBeTypeOf("function");
  expect(leave).not.toThrow();
  expect(subscribeOfflineManifestChanges).not.toHaveBeenCalled();
});

it("reads again when a write lands during a read, and drops the older answer", async () => {
  const { store, onReload } = storeFor("trip-1", true);
  const older = envelope("trip-1", "Older");
  const newer = envelope("trip-1", "Newer");
  let answer: (copy: typeof older) => void = () => {};
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  load.mockResolvedValue(newer);
  store.subscribe(() => {});
  store.write(newer);
  answer(older);
  await vi.waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  expect(onReload).toHaveBeenCalledWith(newer, false);
  expect(load).toHaveBeenCalledTimes(2);
  expect(store.read()).toBe(newer);
});
