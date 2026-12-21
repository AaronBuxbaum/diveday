import { describe, expect, it } from "vitest";
import {
  buildTripManifest,
  type RollCallCheckpoint,
  type RollCallRecord,
} from "@/lib/boarding/manifests";
import { aManifestCrewMember, aManifestDiver, aTripManifest } from "@/test/manifest";
import { boatSheetStatus } from "./boat-sheet-status";
import { t } from "./diver-roll-call-test-fixtures";

/**
 * **A printed Boat tab states what its screen only shows**:
 * the live "back aboard" tally, the dive before still being open, and a later
 * count with someone missing. Failing first: the sheet used to print none.
 */
type Result = RollCallRecord | undefined;

function at(
  checkpoint: RollCallCheckpoint,
  divers: { bookingId?: string; fullName: string; rollCall: Result }[],
  crew: { id: string; fullName: string; rollCall?: Result }[] = [],
) {
  return buildTripManifest({
    trip: aTripManifest().trip,
    checkpoint,
    divers: divers.map((row, index) => aManifestDiver({ bookingId: `seat-${index}`, ...row })),
    crew: crew.map((member) => aManifestCrewMember(member)),
  });
}

const counted = (state: RollCallRecord["state"]): RollCallRecord => ({
  state,
  occurredAt: new Date("2026-07-20T14:00:00Z"),
  recordedByName: "Keiko Tanaka",
});
const BOARDED: Result = counted("boarded");
const MISSING: Result = counted("not_boarded");

function status(checkpoint: RollCallCheckpoint, manifests: ReturnType<typeof at>[]) {
  const manifest = manifests.find((each) => each.checkpoint === checkpoint);
  if (!manifest) throw new Error(`no manifest at ${checkpoint}`);
  return boatSheetStatus({ manifests, manifest, checkpoint, t });
}

describe("the Boat tab sheet's status lines", () => {
  const two = (a: Result, b: Result) => [
    { fullName: "Meera Iyer", rollCall: a },
    { fullName: "Theo Lind", rollCall: b },
  ];

  it("prints nothing at the dock", () => {
    expect(status("departure", [at("departure", two(BOARDED, BOARDED))])).toEqual([]);
  });

  it("prints X of N back aboard after a dive", () => {
    const lines = status("after_dive_1", [
      at("departure", two(BOARDED, BOARDED)),
      at("after_dive_1", two(BOARDED, undefined)),
    ]);
    expect(lines[0]).toBe("1 of 2 passengers back aboard after dive 1");
  });

  it("prints the open roll call of the dive before, as the screen says it", () => {
    const lines = status("after_dive_2", [
      at("departure", two(BOARDED, BOARDED)),
      at("after_dive_1", two(BOARDED, undefined)),
      at("after_dive_2", two(BOARDED, BOARDED)),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("not marked after dive 1");
  });

  it("names a later checkpoint and who is not back aboard there", () => {
    const lines = status("after_dive_1", [
      at("departure", two(BOARDED, BOARDED)),
      at("after_dive_1", two(BOARDED, BOARDED)),
      at("after_dive_2", two(BOARDED, MISSING)),
    ]);
    expect(lines.join(" ")).toContain("after dive 2");
    expect(lines.join(" ")).toContain("Theo Lind");
    expect(lines.join(" ")).toContain("not back aboard");
  });

  it.each([false, true])(
    "keeps a namesake's later missing warning in either roster order (reversed=%s)",
    (reversed) => {
      const rows = [
        { bookingId: "missing-seat", fullName: "Alex Chen", rollCall: MISSING },
        { bookingId: "aboard-seat", fullName: "Alex Chen", rollCall: BOARDED },
      ];
      const later = reversed ? [...rows].reverse() : rows;
      const counted = later.map((row) => ({ ...row, rollCall: BOARDED }));
      const lines = status("after_dive_1", [
        at("departure", counted),
        at("after_dive_1", counted),
        at("after_dive_2", later),
      ]);
      expect(lines.join(" ")).toContain("1 person not back aboard (Alex Chen)");
      expect(lines.join(" ")).toContain("This sheet is out of date");
    },
  );

  it("does not warn at the latest checkpoint", () => {
    const lines = status("after_dive_2", [
      at("departure", two(BOARDED, BOARDED)),
      at("after_dive_1", two(BOARDED, BOARDED)),
      at("after_dive_2", two(BOARDED, MISSING)),
    ]);
    expect(lines.join(" ")).not.toContain("later than this sheet");
  });
});
