import { describe, expect, it } from "vitest";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import {
  heldOfflineRollCallIds,
  offlineEventInCopy,
  offlineSnapshotTokenClaims,
} from "./offline-manifest-events";

const SIGNED = "a".repeat(43);

describe("offlineSnapshotTokenClaims", () => {
  it("reads the first copy ever issued, and the largest numbers there are", () => {
    expect(offlineSnapshotTokenClaims(`0.1.${SIGNED}`)).toEqual({ epoch: 0, revision: 1 });
    const largest = Number.MAX_SAFE_INTEGER;
    expect(offlineSnapshotTokenClaims(`${largest}.${largest}.${SIGNED}`)).toEqual({
      epoch: largest,
      revision: largest,
    });
  });

  it.each([
    `03.9.${SIGNED}`,
    `3.09.${SIGNED}`,
    `3.0.${SIGNED}`,
    `9007199254740992.9.${SIGNED}`,
    `3.9007199254740992.${SIGNED}`,
    `x3.9.${SIGNED}`,
    `3.9.${SIGNED}x`,
    `3.9.${SIGNED.slice(1)}`,
    `3x9.${SIGNED}`,
    "",
  ])("reads nothing from %s", (token) => {
    expect(offlineSnapshotTokenClaims(token)).toBeNull();
  });
});

describe("offlineEventInCopy", () => {
  it("needs two whole revisions past the sync", () => {
    const tap = { syncStatus: "applied" as const, syncedAtRevision: 7 };
    const copy = (revision: number) => ({ erasureEpochToken: `3.${revision}.${SIGNED}` });
    expect(offlineEventInCopy(copy(8), tap)).toBe(false);
    expect(offlineEventInCopy(copy(9), tap)).toBe(true);
    expect(offlineEventInCopy(copy(10), tap)).toBe(true);
  });
});

/** A mark that waits for a person holds back every mark made because of it. */
describe("heldOfflineRollCallIds", () => {
  const event = anOfflineRollCallEvent;
  const held = (events: ReturnType<typeof event>[]) => [...heldOfflineRollCallIds(events)].sort();

  it("holds nothing when no mark waits for review", () => {
    expect(
      held([
        event({ clientEventId: "a" }),
        event({ clientEventId: "b", retractsClientEventId: "a" }),
      ]),
    ).toEqual([]);
  });

  it("holds the undo of a waiting mark, and a mark that saw it", () => {
    expect(
      held([
        event({ clientEventId: "A", reviewRequired: true }),
        event({ clientEventId: "undo", retractsClientEventId: "a" }),
        event({ clientEventId: "Saw", observedEvidenceIds: ["server:1", "CLIENT:A"] }),
        event({ clientEventId: "apart", observedEvidenceIds: ["client:other"] }),
      ]),
    ).toEqual(["a", "saw", "undo"]);
  });

  it("holds a chain whatever order it was queued in", () => {
    expect(
      held([
        event({ clientEventId: "third", retractsClientEventId: "second" }),
        event({ clientEventId: "second", observedEvidenceIds: ["client:first"] }),
        event({ clientEventId: "first", reviewRequired: true }),
      ]),
    ).toEqual(["first", "second", "third"]);
  });

  it("takes only this device's own marks as something a mark depends on", () => {
    expect(
      held([
        event({ clientEventId: "abc", reviewRequired: true }),
        event({ clientEventId: "later", observedEvidenceIds: ["server:abc"] }),
      ]),
    ).toEqual(["abc"]);
  });
});
