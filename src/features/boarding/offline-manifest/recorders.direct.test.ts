import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineArrival,
  appendOfflineChecklistCheck,
  appendOfflineRollCall,
  OfflineManifestError,
} from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { offlineRecorders } from "./recorders";
import { savedCopy } from "./section-fixtures.test-support";

vi.mock("@/features/boarding/offline", async (original) => ({
  ...(await original<typeof import("@/features/boarding/offline")>()),
  appendOfflineRollCall: vi.fn(),
  appendOfflineChecklistCheck: vi.fn(),
  appendOfflineArrival: vi.fn(),
}));

const t = offlineManifestTranslator("en-US");
const appendRollCall = vi.mocked(appendOfflineRollCall);
const appendCheck = vi.mocked(appendOfflineChecklistCheck);
const appendArrival = vi.mocked(appendOfflineArrival);
const SAVED = t("shared.offlineManifest.single.record.saved");
const EXPIRED = t("shared.offlineManifest.single.record.expiredCannotRecord");

function recorders({
  expired = false,
  checkpoint = "after_dive_1" as "departure" | "after_dive_1",
  envelope = savedCopy() as OfflineManifestEnvelope,
} = {}) {
  const spies = {
    setNoteDrafts: vi.fn(),
    setBusyBooking: vi.fn(),
    setBusyChecklistItem: vi.fn(),
    setBusyArrival: vi.fn(),
    setActiveWrites: vi.fn(),
    dispatchSaved: vi.fn(),
    setMessage: vi.fn(),
    reconcile: vi.fn(async () => {}),
  };
  const taps = offlineRecorders({
    t,
    tripId: "trip-1",
    envelope,
    checkpoint,
    expired,
    noteDrafts: { "b-priya": "  surfaced north  " },
    ...spies,
  });
  return { taps, spies };
}

/** Every value a setter held, starting from `initial`, as React would apply its updates. */
function history<T>(setter: ReturnType<typeof vi.fn>, initial: T): T[] {
  const values: T[] = [];
  let current = initial;
  for (const [update] of setter.mock.calls) {
    current = typeof update === "function" ? update(current) : update;
    values.push(current);
  }
  return values;
}

function rollCallEvent(clientEventId: string, syncStatus: OfflineRollCallEvent["syncStatus"]) {
  return {
    clientEventId,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    checkpoint: "after_dive_1" as const,
    status: "boarded" as const,
    occurredAt: `2026-08-01T12:0${clientEventId.length}:00.000Z`,
    syncStatus,
  };
}

function afterTap(events: OfflineRollCallEvent[]) {
  const next = savedCopy() as OfflineManifestEnvelope;
  next.events = events;
  return next;
}

beforeEach(() => {
  appendRollCall.mockReset();
  appendCheck.mockReset();
  appendArrival.mockReset();
  vi.stubGlobal("navigator", { onLine: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("a roll-call tap", () => {
  it("refuses on an expired copy, reporting no receipt", async () => {
    const { taps, spies } = recorders({ expired: true });
    expect(await taps.record({ bookingId: "b-priya" }, { status: "boarded" })).toBe(false);
    expect(spies.setMessage).toHaveBeenCalledWith(EXPIRED);
    expect(spies.setBusyBooking).not.toHaveBeenCalled();
    expect(spies.setActiveWrites).not.toHaveBeenCalled();
  });

  it("hands back the receipt of the tap it just queued, the newest event", async () => {
    const next = afterTap([rollCallEvent("a", "applied"), rollCallEvent("bb", "pending")]);
    appendRollCall.mockResolvedValue(next);
    const { taps, spies } = recorders();
    const receipt = await taps.record({ bookingId: "b-priya" }, { status: "boarded" });
    expect(receipt).toEqual({
      ok: true,
      observedAt: "2026-08-01T12:02:00.000Z",
      eventId: "bb",
      pending: true,
    });
    expect(spies.dispatchSaved).toHaveBeenCalledWith({ type: "loaded", envelope: next });
    expect(spies.setMessage).toHaveBeenLastCalledWith(SAVED);
  });

  it("says a tap already sent is not pending", async () => {
    appendRollCall.mockResolvedValue(afterTap([rollCallEvent("a", "applied")]));
    const { taps } = recorders();
    expect(await taps.record({ bookingId: "b-priya" }, { status: "boarded" })).toMatchObject({
      pending: false,
    });
  });

  it("marks the row busy for the write and counts the write in and out", async () => {
    appendRollCall.mockResolvedValue(afterTap([rollCallEvent("a", "pending")]));
    const { taps, spies } = recorders();
    await taps.record({ crewPersonId: "crew-dana" }, { status: "boarded" });
    expect(history(spies.setBusyBooking, null)).toEqual(["crew-dana", null]);
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
  });

  it("does not ask for a sync with no signal", async () => {
    appendRollCall.mockResolvedValue(afterTap([rollCallEvent("a", "pending")]));
    const { taps, spies } = recorders();
    await taps.record({ bookingId: "b-priya" }, { status: "boarded" });
    expect(spies.reconcile).not.toHaveBeenCalled();
  });

  it("drops only the sent row's draft, and leaves a box already empty as it was", async () => {
    appendRollCall.mockResolvedValue(afterTap([rollCallEvent("a", "pending")]));
    const { taps, spies } = recorders();
    await taps.record({ bookingId: "b-priya" }, { status: "not_boarded" });
    const update = spies.setNoteDrafts.mock.calls[0]?.[0];
    expect(update({ "b-priya": "surfaced north", "b-ben": "kept" })).toEqual({ "b-ben": "kept" });
    const untouched = { "b-ben": "kept" };
    expect(update(untouched)).toBe(untouched);
  });

  it("sends no sentence on a dock boarding, and keeps the draft", async () => {
    appendRollCall.mockResolvedValue(afterTap([rollCallEvent("a", "pending")]));
    const { taps, spies } = recorders({ checkpoint: "departure" });
    await taps.record({ bookingId: "b-priya" }, { status: "boarded" });
    expect(appendRollCall.mock.calls[0]?.[1]).not.toHaveProperty("note", "surfaced north");
    expect(spies.setNoteDrafts).not.toHaveBeenCalled();
  });

  it("reports no receipt when the store refuses, and counts the write out", async () => {
    appendRollCall.mockRejectedValue(new OfflineManifestError("expired"));
    const { taps, spies } = recorders();
    expect(await taps.record({ bookingId: "b-priya" }, { status: "boarded" })).toBe(false);
    expect(spies.setMessage).toHaveBeenLastCalledWith(EXPIRED);
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
  });

  it.each([
    [new OfflineManifestError("unavailable"), "shared.offlineManifest.single.record.unavailable"],
    [new Error("disk full"), "shared.offlineManifest.single.record.genericError"],
  ] as const)("words a refusal of %s", async (error, key) => {
    appendRollCall.mockRejectedValue(error);
    const { taps, spies } = recorders();
    await taps.record({ bookingId: "b-priya" }, { status: "boarded" });
    expect(spies.setMessage).toHaveBeenLastCalledWith(t(key));
  });
});

describe("a checklist tap", () => {
  const checked = {
    clientEventId: "chk-event-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    checklistItemId: "item-1",
    status: "checked" as const,
    note: null,
    occurredAt: "2026-08-01T12:01:00.000Z",
    syncStatus: "pending" as const,
  };

  it("refuses on an expired copy", async () => {
    const { taps, spies } = recorders({ expired: true });
    await taps.recordChecklistCheck("item-1", "checked");
    expect(appendCheck).not.toHaveBeenCalled();
    expect(spies.setMessage).toHaveBeenCalledWith(EXPIRED);
    expect(spies.setBusyChecklistItem).not.toHaveBeenCalled();
  });

  it("takes back the tick it names when cleared, and names nothing when checking", async () => {
    const envelope = savedCopy() as OfflineManifestEnvelope;
    envelope.checklistEvents = [checked];
    appendCheck.mockResolvedValue(envelope);
    const { taps } = recorders({ envelope });
    await taps.recordChecklistCheck("item-1", "cleared");
    expect(appendCheck).toHaveBeenLastCalledWith("trip-1", {
      checklistItemId: "item-1",
      status: "cleared",
      note: null,
      retractsClientEventId: "chk-event-1",
    });
    await taps.recordChecklistCheck("item-1", "checked");
    expect(appendCheck).toHaveBeenLastCalledWith("trip-1", {
      checklistItemId: "item-1",
      status: "checked",
      note: null,
      retractsClientEventId: undefined,
    });
  });

  it("saves, syncs with signal, and frees only its own item", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    const next = savedCopy() as OfflineManifestEnvelope;
    appendCheck.mockResolvedValue(next);
    const { taps, spies } = recorders();
    await taps.recordChecklistCheck("item-1", "checked");
    expect(spies.dispatchSaved).toHaveBeenCalledWith({ type: "loaded", envelope: next });
    expect(spies.setMessage).toHaveBeenLastCalledWith(SAVED);
    expect(spies.reconcile).toHaveBeenCalledTimes(1);
    expect(history(spies.setBusyChecklistItem, null)).toEqual(["item-1", null]);
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
    const release = spies.setBusyChecklistItem.mock.calls.at(-1)?.[0];
    expect(release("item-2")).toBe("item-2");
  });

  it("does not sync with no signal", async () => {
    appendCheck.mockResolvedValue(savedCopy() as OfflineManifestEnvelope);
    const { taps, spies } = recorders();
    await taps.recordChecklistCheck("item-1", "checked");
    expect(spies.reconcile).not.toHaveBeenCalled();
  });

  it("words the store's refusal and counts the write out", async () => {
    appendCheck.mockRejectedValue(new OfflineManifestError("not_allowed"));
    const { taps, spies } = recorders();
    await taps.recordChecklistCheck("item-1", "checked");
    expect(spies.setMessage).toHaveBeenLastCalledWith(
      t("shared.offlineManifest.single.record.notAllowed"),
    );
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
    expect(history(spies.setBusyChecklistItem, null)).toEqual(["item-1", null]);
  });
});

describe("a counter tap", () => {
  const arrived = {
    clientEventId: "arrival-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    status: "arrived" as const,
    occurredAt: "2026-08-01T12:01:00.000Z",
    syncStatus: "pending" as const,
  };

  it("refuses on an expired copy", async () => {
    const { taps, spies } = recorders({ expired: true });
    await taps.recordArrival("b-priya", "arrived");
    expect(appendArrival).not.toHaveBeenCalled();
    expect(spies.setMessage).toHaveBeenCalledWith(EXPIRED);
    expect(spies.setBusyArrival).not.toHaveBeenCalled();
  });

  it("takes back the arrival it names when cleared, and names nothing when arriving", async () => {
    const envelope = savedCopy() as OfflineManifestEnvelope;
    envelope.arrivalEvents = [arrived];
    appendArrival.mockResolvedValue(envelope);
    const { taps } = recorders({ envelope });
    await taps.recordArrival("b-priya", "cleared");
    expect(appendArrival).toHaveBeenLastCalledWith("trip-1", {
      bookingId: "b-priya",
      status: "cleared",
      retractsClientEventId: "arrival-1",
    });
    await taps.recordArrival("b-priya", "arrived");
    expect(appendArrival).toHaveBeenLastCalledWith("trip-1", {
      bookingId: "b-priya",
      status: "arrived",
      retractsClientEventId: undefined,
    });
  });

  it("saves, syncs with signal, and frees only its own seat", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    const next = savedCopy() as OfflineManifestEnvelope;
    appendArrival.mockResolvedValue(next);
    const { taps, spies } = recorders();
    await taps.recordArrival("b-priya", "arrived");
    expect(spies.dispatchSaved).toHaveBeenCalledWith({ type: "loaded", envelope: next });
    expect(spies.setMessage).toHaveBeenLastCalledWith(SAVED);
    expect(spies.reconcile).toHaveBeenCalledTimes(1);
    expect(history(spies.setBusyArrival, null)).toEqual(["b-priya", null]);
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
    const release = spies.setBusyArrival.mock.calls.at(-1)?.[0];
    expect(release("b-ben")).toBe("b-ben");
  });

  it("does not sync with no signal", async () => {
    appendArrival.mockResolvedValue(savedCopy() as OfflineManifestEnvelope);
    const { taps, spies } = recorders();
    await taps.recordArrival("b-priya", "arrived");
    expect(spies.reconcile).not.toHaveBeenCalled();
  });

  it("words the store's refusal and counts the write out", async () => {
    appendArrival.mockRejectedValue(new OfflineManifestError("expired"));
    const { taps, spies } = recorders();
    await taps.recordArrival("b-priya", "arrived");
    expect(spies.setMessage).toHaveBeenLastCalledWith(EXPIRED);
    expect(history(spies.setActiveWrites, 0)).toEqual([1, 0]);
    expect(history(spies.setBusyArrival, null)).toEqual(["b-priya", null]);
  });
});
