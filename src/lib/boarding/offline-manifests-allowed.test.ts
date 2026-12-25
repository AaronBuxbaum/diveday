import { describe, expect, it } from "vitest";
import { mapNonEmpty, type NonEmptyList } from "@/lib/platform/non-empty-list";
import {
  anOfflineChecklistEvent,
  anOfflineDiver,
  anOfflineManifest,
  anOfflineManifestEnvelope,
} from "@/test/offline-manifest";
import {
  latestOfflineArrival,
  latestOfflineChecklistCheck,
  refusedOfflineArrival,
} from "./offline-manifest-latest-records";
import {
  canRecordOfflineArrival,
  canRecordOfflineChecklistCheck,
  canRecordOfflineCrewStatus,
  canRecordOfflineStatus,
  type OfflineArrivalEvent,
} from "./offline-manifests";

type Diver = Parameters<typeof anOfflineDiver>[0];
const crewMember = (id: string) => ({ id, fullName: id, roles: [] });

function copyOf(...manifests: NonEmptyList<Parameters<typeof anOfflineManifest>[0]>) {
  const saved = mapNonEmpty(manifests, (manifest) => anOfflineManifest(manifest));
  return anOfflineManifestEnvelope({ snapshot: { manifests: saved } }).snapshot;
}
const dockCopy = (diver: Diver) =>
  copyOf({ checkpoint: "departure", crew: [], divers: [anOfflineDiver(diver)] });

describe("what an offline copy lets a crew record", () => {
  it("counts a diver standing on the boat, ready or not, unless the desk sent them away", () => {
    const aboard = (diver: Diver) =>
      canRecordOfflineStatus(dockCopy(diver), "booking-1", "boarded", "departure", true);
    const blocked = { status: "blocked" as const, blockers: [] };
    expect(aboard({ readiness: blocked, notHere: false })).toBe(true);
    expect(aboard({ readiness: blocked, notHere: true })).toBe(false);
    expect(aboard({ readiness: blocked, notHere: false, turnedAway: true })).toBe(false);
  });

  it("finds a crew member or diver on any one checkpoint's list", () => {
    const copy = copyOf(
      { checkpoint: "departure", crew: [crewMember("sal"), crewMember("dana")], divers: [] },
      { checkpoint: "after_dive_1", crew: [crewMember("dana")], divers: [anOfflineDiver()] },
    );
    const crewMay = (id: string, status: "boarded" | "not_boarded" | "cleared", dive: 1 | 2) =>
      canRecordOfflineCrewStatus(copy, id, status, `after_dive_${dive}`);
    expect(crewMay("sal", "not_boarded", 1)).toBe(true);
    expect(crewMay("sal", "cleared", 2)).toBe(true);
    expect(crewMay("dana", "boarded", 1)).toBe(true);
    expect(crewMay("sal", "boarded", 1)).toBe(false);
    expect(canRecordOfflineArrival(copy, "booking-1")).toBe(true);
    expect(canRecordOfflineArrival(copy, "booking-2")).toBe(false);
  });

  it("ticks only an item the copy lists", () => {
    const items = [
      { id: "oxygen", label: "Oxygen aboard" },
      { id: "radio", label: "Radio check" },
    ];
    const { snapshot } = anOfflineManifestEnvelope({ snapshot: { checklist: { items } } });
    expect(canRecordOfflineChecklistCheck(snapshot, "radio")).toBe(true);
    expect(canRecordOfflineChecklistCheck(snapshot, "flares")).toBe(false);
    expect(canRecordOfflineChecklistCheck({ ...snapshot, checklist: undefined }, "radio")).toBe(
      false,
    );
  });
});

const arrival = (overrides: Partial<OfflineArrivalEvent> = {}): OfflineArrivalEvent => ({
  clientEventId: "arrival-1",
  snapshotId: "snapshot-1",
  snapshotSavedAt: "2026-07-20T11:00:00.000Z",
  tripId: "trip-1",
  bookingId: "booking-1",
  status: "arrived",
  occurredAt: "2026-07-20T11:30:00.000Z",
  syncStatus: "pending",
  ...overrides,
});

describe("one seat at the counter", () => {
  it("is not here once a tap took back the arrival the copy was saved with", () => {
    const copy = dockCopy({ checkedIn: true });
    expect(latestOfflineArrival(copy, "booking-1", [])).toMatchObject({ local: false });
    expect(
      latestOfflineArrival(copy, "booking-1", [arrival({ status: "cleared" })]),
    ).toBeUndefined();
  });

  it("names the later-queued of two refusals made in the same instant", () => {
    const refused = (clientEventId: string) =>
      arrival({ clientEventId, syncStatus: "rejected", rejectionReason: `why-${clientEventId}` });
    expect(refusedOfflineArrival("booking-1", [refused("a"), refused("b")])).toEqual({
      clientEventId: "b",
      reason: "why-b",
    });
  });
});

describe("one checklist item", () => {
  const at = "2026-07-20T11:30:00.000Z";
  const check = { state: "checked" as const, occurredAt: at, recordedByName: "Dana", note: null };
  const { snapshot } = anOfflineManifestEnvelope({
    snapshot: { checklist: { items: [{ id: "oxygen", label: "Oxygen aboard", check }] } },
  });
  const tap = (overrides: Parameters<typeof anOfflineChecklistEvent>[0]) =>
    anOfflineChecklistEvent({ checklistItemId: "oxygen", occurredAt: at, ...overrides });

  it("is the saved tick, already sent and not this device's, with nothing queued", () => {
    expect(latestOfflineChecklistCheck(snapshot, "oxygen", [])).toEqual({
      ...check,
      pending: false,
      local: false,
    });
  });

  it("is the later-queued of two taps made in the same instant, over a tick just as old", () => {
    const read = (...taps: ReturnType<typeof tap>[]) =>
      latestOfflineChecklistCheck(snapshot, "oxygen", taps);
    const tick = tap({ clientEventId: "tick" });
    const untick = tap({ clientEventId: "untick", status: "cleared" });
    expect(read(untick, tick)).toMatchObject({ local: true, clientEventId: "tick" });
    expect(read(tick, untick)).toBeUndefined();
  });
});
