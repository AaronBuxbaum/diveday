// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listOfflineManifests,
  subscribeOfflineManifestChanges,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { savedCopy } from "./section-fixtures.test-support";
import {
  foreignPendingTrip,
  hasForeignPendingManifestChanges,
  useSavedManifestList,
  useTripPendingManifestInventory,
} from "./use-saved-manifest-list";

vi.mock("@/features/boarding/offline", () => ({
  listOfflineManifests: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(),
  syncOfflineManifest: vi.fn(),
}));

const list = vi.mocked(listOfflineManifests);
const subscribe = vi.mocked(subscribeOfflineManifestChanges);
const sync = vi.mocked(syncOfflineManifest);
let changed: () => void = () => {};
const unsubscribe = vi.fn();

/** One trip's saved copy for `shop`, with `pending` taps waiting to send. */
function copy(tripId: string, shop: string, pending = 0, title = "Two-Tank Reef") {
  const envelope = savedCopy();
  envelope.snapshot.shop.slug = shop;
  const trip = envelope.snapshot.manifests[0]?.trip;
  if (!trip) throw new Error("fixture missing trip");
  trip.id = tripId;
  trip.title = title;
  envelope.events = Array.from({ length: pending }, (_, index) => ({
    clientEventId: `${tripId}-event-${index}`,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId,
    bookingId: "b-priya",
    checkpoint: "departure" as const,
    status: "boarded" as const,
    occurredAt: "2026-08-01T12:01:00.000Z",
    syncStatus: "pending" as const,
  }));
  return envelope;
}

const titleOf = (envelope: OfflineManifestEnvelope) => envelope.snapshot.manifests[0]?.trip.title;

function online(value: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);
}

beforeEach(() => {
  list.mockReset();
  sync.mockReset();
  unsubscribe.mockReset();
  subscribe.mockReset().mockImplementation((listener) => {
    changed = () => listener("trip-1", { origin: "same-document", reason: "record" });
    return unsubscribe;
  });
  online(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("hasForeignPendingManifestChanges", () => {
  it("finds another shop's unsent taps, and only once a shop is known", () => {
    const foreign = copy("trip-2", "reef-runners", 1);
    expect(hasForeignPendingManifestChanges([foreign], "blue-mantis")).toBe(true);
    expect(hasForeignPendingManifestChanges([foreign], null)).toBe(false);
    expect(hasForeignPendingManifestChanges([copy("trip-2", "reef-runners")], "blue-mantis")).toBe(
      false,
    );
    expect(
      hasForeignPendingManifestChanges([copy("trip-1", "blue-mantis", 1)], "blue-mantis"),
    ).toBe(false);
  });
});

describe("foreignPendingTrip", () => {
  it("reads the whole inventory with no trip selected", () => {
    expect(foreignPendingTrip([copy("trip-2", "reef-runners", 1)], null, "blue-mantis")).toBe(true);
  });

  it("takes the selected copy over its own inventory row", () => {
    const listed = copy("trip-2", "reef-runners", 1);
    const selectedSent = copy("trip-2", "reef-runners", 0);
    expect(foreignPendingTrip([listed], selectedSent, "blue-mantis")).toBe(false);
    expect(foreignPendingTrip([copy("trip-2", "reef-runners")], listed, "blue-mantis")).toBe(true);
  });

  it("keeps every other trip's row beside the selected copy", () => {
    const other = copy("trip-3", "reef-runners", 1);
    expect(foreignPendingTrip([other], copy("trip-2", "blue-mantis"), "blue-mantis")).toBe(true);
  });

  it("keeps another shop's waiting copy with no trip beside a selected copy with none", () => {
    const foreign = copy("trip-2", "reef-runners", 1);
    foreign.snapshot.manifests = [];
    const selected = copy("trip-1", "blue-mantis");
    selected.snapshot.manifests = [];
    expect(foreignPendingTrip([foreign], selected, "blue-mantis")).toBe(true);
  });

  it("reads the whole inventory beside a selected copy with no trip", () => {
    const tripless = copy("trip-2", "reef-runners", 1);
    tripless.snapshot.manifests = [];
    expect(foreignPendingTrip([copy("trip-3", "reef-runners", 1)], tripless, "blue-mantis")).toBe(
      true,
    );
  });
});

describe("useTripPendingManifestInventory", () => {
  const CAUGHT_UP = "Everything's sent.";

  function inventory({
    tripId = "trip-1",
    tenant = "blue-mantis",
    revision = 1,
    caughtUp = CAUGHT_UP,
  } = {}) {
    const ready = { current: false };
    const spies = { setList: vi.fn(), setMessage: vi.fn(), onInventoryReady: vi.fn() };
    const hook = renderHook(() =>
      useTripPendingManifestInventory({
        tripId,
        tenantSlugRef: { current: tenant },
        verifiedTenantRevision: revision,
        inventoryReadyRef: ready,
        allCaughtUpMessage: caughtUp,
        ...spies,
      }),
    );
    return { ...hook, ready, ...spies };
  }

  const settle = () => act(async () => {});

  it("reads the inventory once open, and calls it ready", async () => {
    const saved = [copy("trip-1", "blue-mantis")];
    list.mockResolvedValue(saved);
    const { ready, setList, onInventoryReady, setMessage } = inventory();
    expect(ready.current).toBe(false);
    await settle();
    expect(setList).toHaveBeenCalledWith(saved);
    expect(onInventoryReady).toHaveBeenCalledWith(saved);
    expect(ready.current).toBe(true);
    expect(setMessage).not.toHaveBeenCalled();
  });

  it("takes back an all-sent line while another shop's taps still wait", async () => {
    list.mockResolvedValue([copy("trip-2", "reef-runners", 1)]);
    const { setMessage } = inventory();
    await settle();
    const update = setMessage.mock.calls[0]?.[0];
    expect(update(CAUGHT_UP)).toBe("");
    expect(update("Saved.")).toBe("Saved.");
  });

  it.each([
    ["before the shop is verified", { revision: 0 }],
    ["with no all-sent line to take back", { caughtUp: "" }],
  ])("leaves the message alone %s", async (_, options) => {
    list.mockResolvedValue([copy("trip-2", "reef-runners", 1)]);
    const { setMessage } = inventory(options);
    await settle();
    expect(setMessage).not.toHaveBeenCalled();
  });

  it("is not ready while a reread is out, and drops an older read that answers late", async () => {
    let answerFirst: (value: OfflineManifestEnvelope[]) => void = () => {};
    list
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
      )
      .mockResolvedValueOnce([copy("trip-1", "blue-mantis", 0, "Newer")]);
    const { ready, setList } = inventory();
    act(() => changed());
    expect(ready.current).toBe(false);
    await settle();
    expect(ready.current).toBe(true);
    answerFirst([copy("trip-1", "blue-mantis", 0, "Older")]);
    await settle();
    expect(setList).toHaveBeenCalledTimes(1);
    expect(titleOf(setList.mock.calls[0]?.[0][0])).toBe("Newer");
  });

  it("rereads when the device comes back online", async () => {
    list.mockResolvedValue([]);
    inventory();
    await settle();
    window.dispatchEvent(new Event("online"));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("stays not ready after a failed read", async () => {
    list.mockRejectedValue(new Error("locked"));
    const { ready, setList } = inventory();
    await settle();
    expect(ready.current).toBe(false);
    expect(setList).not.toHaveBeenCalled();
  });

  it("stops listening, and drops a read still out, once closed", async () => {
    let answer: (value: OfflineManifestEnvelope[]) => void = () => {};
    list.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { unmount, ready, setList } = inventory();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    answer([]);
    await settle();
    expect(setList).not.toHaveBeenCalled();
    expect(ready.current).toBe(false);
    window.dispatchEvent(new Event("online"));
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("reads nothing with no trip", () => {
    inventory({ tripId: "" });
    expect(list).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });
});

describe("useSavedManifestList", () => {
  function listing({
    tenant = "blue-mantis",
    round = 4,
  }: {
    tenant?: string | null;
    round?: number | null;
  } = {}) {
    const tenantSlugRef = { current: tenant };
    const spies = {
      setList: vi.fn(),
      setMessage: vi.fn(),
      handleTenantChanged: vi.fn(),
      onRoundSuperseded: vi.fn((): "verifying" | "waiting" => "verifying"),
      onRoundLanded: vi.fn(),
      initialListMessage: vi.fn(
        (saved: OfflineManifestEnvelope[], shop: string) => `initial ${saved.length} ${shop}`,
      ),
      reconciledListMessage: vi.fn(
        (saved: OfflineManifestEnvelope[], shop: string) => `reconciled ${saved.length} ${shop}`,
      ),
    };
    const { result } = renderHook(() =>
      useSavedManifestList({
        tenantSlugRef,
        getTenantRound: () => round,
        syncPausedMessage: "Sync paused",
        ...spies,
      }),
    );
    return { run: result.current, tenantSlugRef, ...spies };
  }

  it("does nothing until a shop is known", async () => {
    const { run, setMessage } = listing();
    await run([copy("trip-1", "blue-mantis", 1)], null);
    expect(setMessage).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it("words the list from this shop's copies only, and sends nothing with no signal", async () => {
    online(false);
    const { run, setMessage, initialListMessage } = listing();
    const mine = copy("trip-1", "blue-mantis", 1);
    await run([mine, copy("trip-2", "reef-runners", 1)], "blue-mantis");
    expect(initialListMessage).toHaveBeenCalledWith([mine], "blue-mantis");
    expect(setMessage).toHaveBeenCalledWith("initial 1 blue-mantis");
    expect(sync).not.toHaveBeenCalled();
  });

  it("says nothing of the list for a shop no longer signed in", async () => {
    online(false);
    const { run, setMessage } = listing({ tenant: "reef-runners" });
    await run([copy("trip-1", "blue-mantis")], "blue-mantis");
    expect(setMessage).not.toHaveBeenCalled();
  });

  it("sends only this shop's copies with taps waiting, and lists what came back", async () => {
    const mine = copy("trip-1", "blue-mantis", 1);
    const sent = copy("trip-1", "blue-mantis", 0, "Sent");
    const quiet = copy("trip-3", "blue-mantis");
    const foreign = copy("trip-2", "reef-runners", 1);
    sync.mockResolvedValue(sent);
    const { run, setList, setMessage } = listing();
    await run([mine, quiet, foreign], "blue-mantis");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith("trip-1", "blue-mantis", 4);
    expect(setList).toHaveBeenCalledWith([sent, quiet, foreign]);
    expect(setMessage).toHaveBeenLastCalledWith("reconciled 3 blue-mantis");
  });

  it("words nothing for a device with no shop signed in", async () => {
    online(false);
    const { run, setMessage } = listing({ tenant: null });
    await run([copy("trip-1", "blue-mantis", 1)], null);
    expect(setMessage).not.toHaveBeenCalled();
  });

  it("sends under round zero as round zero", async () => {
    sync.mockResolvedValue(copy("trip-1", "blue-mantis"));
    const { run } = listing({ round: 0 });
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(sync).toHaveBeenCalledWith("trip-1", "blue-mantis", 0);
  });

  it("sends with no round when none was opened", async () => {
    sync.mockResolvedValue(copy("trip-1", "blue-mantis"));
    const { run } = listing({ round: null });
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(sync).toHaveBeenCalledWith("trip-1", "blue-mantis", undefined);
  });

  it("sends nothing when nothing waits", async () => {
    const { run, setList } = listing();
    await run([copy("trip-1", "blue-mantis")], "blue-mantis");
    expect(sync).not.toHaveBeenCalled();
    expect(setList).not.toHaveBeenCalled();
  });

  it("keeps the saved copy where its send failed, and says sync is paused when it was", async () => {
    const failed = copy("trip-1", "blue-mantis", 1);
    sync.mockRejectedValue(Object.assign(new Error("paused"), { code: "sync_paused" }));
    const { run, setList, setMessage, handleTenantChanged } = listing();
    await run([failed], "blue-mantis");
    expect(setList).toHaveBeenCalledWith([failed]);
    expect(setMessage).toHaveBeenLastCalledWith("Sync paused");
    expect(handleTenantChanged).not.toHaveBeenCalled();
  });

  it("says the reconciled line after a failure that is not a pause", async () => {
    sync.mockRejectedValue(Object.assign(new Error("down"), { code: "sync_unreachable" }));
    const { run, setMessage } = listing();
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(setMessage).toHaveBeenLastCalledWith("reconciled 1 blue-mantis");
  });

  it("quarantines once on a shop change, and lists nothing", async () => {
    sync.mockRejectedValue(Object.assign(new Error("shop"), { code: "shop_changed" }));
    const { run, setList, handleTenantChanged } = listing();
    await run([copy("trip-1", "blue-mantis", 1), copy("trip-3", "blue-mantis", 1)], "blue-mantis");
    expect(handleTenantChanged).toHaveBeenCalledTimes(1);
    expect(setList).not.toHaveBeenCalled();
  });

  it("leaves the list as it is while a newer round is verified, and never quarantines", async () => {
    sync.mockRejectedValue(Object.assign(new Error("round"), { code: "round_superseded" }));
    const { run, setList, handleTenantChanged, onRoundSuperseded } = listing();
    await run([copy("trip-1", "blue-mantis", 1), copy("trip-3", "blue-mantis", 1)], "blue-mantis");
    expect(onRoundSuperseded).toHaveBeenCalledExactlyOnceWith("blue-mantis", 4);
    expect(handleTenantChanged).not.toHaveBeenCalled();
    expect(setList).not.toHaveBeenCalled();
  });

  it("lists what is waiting once a newer round is not checked again", async () => {
    sync.mockRejectedValue(Object.assign(new Error("round"), { code: "round_superseded" }));
    const { run, setMessage, onRoundSuperseded, onRoundLanded } = listing();
    onRoundSuperseded.mockReturnValue("waiting");
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(setMessage).toHaveBeenLastCalledWith("reconciled 1 blue-mantis");
    expect(onRoundLanded).not.toHaveBeenCalled();
  });

  it.each([
    ["one trip's sync landed", [copy("trip-1", "blue-mantis"), null], 1],
    ["no sync landed", [null, null], 0],
  ])("notes a landed round only when %s", async (_, answers, times) => {
    for (const answer of answers) sync.mockResolvedValueOnce(answer);
    const { run, onRoundLanded, onRoundSuperseded } = listing();
    await run([copy("trip-1", "blue-mantis", 1), copy("trip-3", "blue-mantis", 1)], "blue-mantis");
    expect(onRoundLanded).toHaveBeenCalledTimes(times);
    expect(onRoundSuperseded).not.toHaveBeenCalled();
  });

  it("quarantines when one trip meets a real switch and another only a newer round", async () => {
    sync.mockImplementation(async (tripId) => {
      throw Object.assign(new Error("no"), {
        code: tripId === "trip-1" ? "round_superseded" : "shop_changed",
      });
    });
    const { run, handleTenantChanged, onRoundSuperseded } = listing();
    await run([copy("trip-1", "blue-mantis", 1), copy("trip-3", "blue-mantis", 1)], "blue-mantis");
    expect(handleTenantChanged).toHaveBeenCalledTimes(1);
    expect(onRoundSuperseded).not.toHaveBeenCalled();
  });

  it.each([
    ["a bare error", new Error("shop_changed")],
    ["a string", "shop_changed"],
    ["nothing", null],
  ])("reads %s as no shop change", async (_, error) => {
    sync.mockRejectedValue(error);
    const { run, handleTenantChanged, setList } = listing();
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(handleTenantChanged).not.toHaveBeenCalled();
    expect(setList).toHaveBeenCalled();
  });

  it("lists nothing when the signed-in shop changed while it sent", async () => {
    const { run, setList, tenantSlugRef } = listing();
    sync.mockImplementation(async () => {
      tenantSlugRef.current = "reef-runners";
      return copy("trip-1", "blue-mantis");
    });
    await run([copy("trip-1", "blue-mantis", 1)], "blue-mantis");
    expect(setList).not.toHaveBeenCalled();
  });

  it("skips a waiting copy with no trip, and keeps it listed", async () => {
    const tripless = copy("trip-1", "blue-mantis", 1);
    tripless.snapshot.manifests = [];
    const { run, setList } = listing();
    await run([tripless], "blue-mantis");
    expect(sync).not.toHaveBeenCalled();
    expect(setList).toHaveBeenCalledWith([tripless]);
  });
});
