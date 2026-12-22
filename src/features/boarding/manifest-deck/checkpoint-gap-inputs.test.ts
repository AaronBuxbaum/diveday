import { describe, expect, it } from "vitest";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { withSavedEvidence } from "@/test/saved-roll-call-evidence";
import { crewSnapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineCheckpointGapInputs, offlinePreviousGaps } from "./checkpoint-gap-inputs";

/**
 * After dive 1: one diver back aboard, one recorded not back aboard, one crew member counted and
 * one not. Departure and after dive 2 carry no result for anybody.
 */
function afterDiveOneCounted(): OfflineManifestEnvelope {
  const copy = crewSnapshot();
  const afterDiveOne = copy.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
  if (!afterDiveOne) throw new Error("fixture lost after dive 1");
  const mark = (state: "boarded" | "not_boarded") => ({
    state,
    occurredAt: "2026-07-20T13:30:00.000Z",
    recordedByName: "Sal",
    implied: false,
  });
  for (const diver of afterDiveOne.divers)
    diver.rollCall = mark(diver.bookingId === "ready" ? "boarded" : "not_boarded");
  const dana = afterDiveOne.crew.find((member) => member.id === "crew-dana");
  if (!dana) throw new Error("fixture lost its crew");
  dana.rollCall = mark("boarded");
  withSavedEvidence(copy);
  return { snapshot: copy, events: [], checklistEvents: [], arrivalEvents: [] };
}

describe("offlineCheckpointGapInputs", () => {
  it("counts each checkpoint's divers from the saved copy, absence as nobody having said", () => {
    const inputs = offlineCheckpointGapInputs(afterDiveOneCounted());
    expect(inputs.map((input) => input.checkpoint)).toEqual([
      "departure",
      "after_dive_1",
      "after_dive_2",
    ]);
    expect(inputs.map((input) => input.summary)).toEqual([
      { boarded: 0, awaiting: 2, notBackAboard: 0 },
      { boarded: 1, awaiting: 0, notBackAboard: 1 },
      { boarded: 0, awaiting: 2, notBackAboard: 0 },
    ]);
  });

  it("carries each crew member's own result at each checkpoint", () => {
    const afterDiveOne = offlineCheckpointGapInputs(afterDiveOneCounted())[1];
    expect(afterDiveOne?.crew.map((member) => member.id)).toEqual(["crew-dana", "crew-sal"]);
    expect(afterDiveOne?.crew[0]?.rollCall?.state).toBe("boarded");
    expect(afterDiveOne?.crew[1]?.rollCall).toBeUndefined();
  });
});

describe("offlinePreviousGaps", () => {
  it("keys the gap left after dive 1 by the checkpoint being opened next", () => {
    const gaps = offlinePreviousGaps(afterDiveOneCounted());
    expect([...gaps.keys()]).toEqual(["after_dive_2"]);
    expect(gaps.get("after_dive_2")).toMatchObject({
      kind: "unmarked",
      checkpoint: "after_dive_1",
      divers: 0,
      crew: 0,
      missing: 1,
    });
  });
});
