import { describe, expect, it } from "vitest";
import {
  checkpointGap,
  homewardCheckpointGap,
  isHomewardStage,
  laterCheckpointMissing,
  plannedDivesWithout,
  previousCheckpointGaps,
} from "./checkpoint-gaps";
import type { RollCallCheckpoint } from "./manifests";

/**
 * The two roll-call warnings. Divers are the ones the
 * checkpoint's completeness verdict closes on; crew follow Today's population
 * rule, and the two halves are reported apart.
 */
type Named = Parameters<typeof laterCheckpointMissing>[0][number];
type Crew = { id: string; state?: "boarded" | "not_boarded"; implied?: boolean };

function at(
  checkpoint: RollCallCheckpoint,
  counts: {
    awaiting?: number;
    notBackAboard?: number;
    boarded?: number;
    notBoarded?: number;
    crew?: Crew[];
  } = {},
) {
  return {
    checkpoint,
    summary: {
      totalDivers: 8,
      ready: 8,
      blocked: 0,
      boarded: counts.boarded ?? 0,
      notBoarded: counts.notBoarded ?? 0,
      notBackAboard: counts.notBackAboard ?? 0,
      awaiting: counts.awaiting ?? 0,
      unaccountedFor: (counts.awaiting ?? 0) + (counts.notBackAboard ?? 0),
      overCapacity: 0,
      overBoatCapacity: 0,
      notHere: 0,
    },
    crew: (counts.crew ?? []).map((member) => ({
      id: member.id,
      rollCall: member.state
        ? {
            state: member.state,
            implied: member.implied,
            occurredAt: new Date("2026-10-14T12:00:00Z"),
            recordedByName: "Marco",
          }
        : undefined,
    })),
  };
}

describe("checkpointGap", () => {
  it("reports divers and crew apart, and the people marked not back aboard on their own", () => {
    const list = [
      at("departure", {
        crew: [
          { id: "dm", state: "boarded" },
          { id: "ow", state: "boarded" },
        ],
      }),
      at("after_dive_1", {
        awaiting: 1,
        notBackAboard: 1,
        crew: [{ id: "dm" }, { id: "ow", state: "not_boarded" }],
      }),
    ];
    expect(checkpointGap(list, "after_dive_1")).toEqual({
      kind: "unmarked",
      checkpoint: "after_dive_1",
      divers: 1,
      crew: 1,
      missing: 2,
    });
  });

  it("is null when everyone is accounted for", () => {
    expect(checkpointGap([at("departure"), at("after_dive_1")], "after_dive_1")).toBeNull();
  });

  it("is null for a checkpoint the trip does not have", () => {
    expect(checkpointGap([at("departure", { awaiting: 1 })], "after_dive_1")).toBeNull();
  });

  it("does not count a diver left ashore at the dock — the dock's not boarded is settled", () => {
    expect(checkpointGap([at("departure", { notBoarded: 2 })], "departure")).toBeNull();
    expect(
      checkpointGap([at("departure"), at("after_dive_1", { notBoarded: 2 })], "after_dive_1"),
    ).toBeNull();
  });

  it("names a crew member still in the water even when every diver is back", () => {
    const list = [
      at("departure"),
      at("after_dive_1"),
      at("after_dive_2", { crew: [{ id: "dm", state: "not_boarded" }] }),
    ];
    expect(checkpointGap(list, "after_dive_2")).toEqual({
      kind: "unmarked",
      checkpoint: "after_dive_2",
      divers: 0,
      crew: 0,
      missing: 1,
    });
  });

  describe("the crew population rule Today keeps (inAfterDivePopulation)", () => {
    it("leaves out crew nobody has ever counted, so a shop without crew roll call is not warned", () => {
      const list = [
        at("departure", { crew: [{ id: "dm" }, { id: "ow" }] }),
        at("after_dive_1", { crew: [{ id: "dm" }, { id: "ow" }] }),
      ];
      expect(checkpointGap(list, "after_dive_1")).toBeNull();
    });

    it("counts an unmarked crew member boarded at the dock", () => {
      const list = [
        at("departure", { crew: [{ id: "dm", state: "boarded" }, { id: "ow" }] }),
        at("after_dive_1", { crew: [{ id: "dm" }, { id: "ow" }] }),
      ];
      expect(checkpointGap(list, "after_dive_1")).toMatchObject({ divers: 0, crew: 1 });
    });

    it("counts one with a result at a later after-dive checkpoint", () => {
      const list = [
        at("departure", { crew: [{ id: "dm" }] }),
        at("after_dive_1", { crew: [{ id: "dm" }] }),
        at("after_dive_2", { crew: [{ id: "dm", state: "boarded" }] }),
      ];
      expect(checkpointGap(list, "after_dive_1")).toMatchObject({ crew: 1 });
    });

    it("leaves out one the dock recorded ashore", () => {
      const list = [
        at("departure", { crew: [{ id: "dm", state: "not_boarded" }] }),
        at("after_dive_1", { crew: [{ id: "dm" }] }),
      ];
      expect(checkpointGap(list, "after_dive_1")).toBeNull();
    });

    it("does not let a carried-forward result put somebody in the count", () => {
      const list = [
        at("departure", { crew: [{ id: "dm" }] }),
        at("after_dive_1", { crew: [{ id: "dm", state: "not_boarded", implied: true }] }),
        at("after_dive_2", { crew: [{ id: "dm" }] }),
      ];
      expect(checkpointGap(list, "after_dive_2")).toBeNull();
    });
  });
});

describe("previousCheckpointGaps", () => {
  it("keys each checkpoint by the gap at the one before it", () => {
    const gaps = previousCheckpointGaps([
      at("departure", { awaiting: 1 }),
      at("after_dive_1", { awaiting: 2 }),
      at("after_dive_2"),
      at("after_dive_3", { notBackAboard: 1 }),
    ]);
    // The dock is never the "before": dive 1's count is what settles who is aboard.
    expect(gaps.has("after_dive_1")).toBe(false);
    expect(gaps.get("after_dive_2")).toEqual({
      kind: "unmarked",
      checkpoint: "after_dive_1",
      divers: 2,
      crew: 0,
      missing: 0,
    });
    // Dive 2 closed, so opening dive 3 warns about nothing.
    expect(gaps.has("after_dive_3")).toBe(false);
    // The dock has nothing before it.
    expect(gaps.has("departure")).toBe(false);
  });

  it("is empty for a departure counted all the way through", () => {
    expect(previousCheckpointGaps([at("departure"), at("after_dive_1")]).size).toBe(0);
  });

  it("raises nothing for crew a shop never counts", () => {
    const crew = [{ id: "dm" }];
    expect(
      previousCheckpointGaps([
        at("departure", { crew }),
        at("after_dive_1", { boarded: 8, crew }),
        at("after_dive_2", { crew }),
      ]).size,
    ).toBe(0);
  });
});

describe("homewardCheckpointGap", () => {
  it("asks the last after-dive checkpoint, the head count of who is aboard now", () => {
    expect(
      homewardCheckpointGap([
        at("departure"),
        at("after_dive_1", { boarded: 8 }),
        at("after_dive_2", { boarded: 5, awaiting: 3 }),
      ]),
    ).toEqual({ kind: "unmarked", checkpoint: "after_dive_2", divers: 3, crew: 0, missing: 0 });
  });

  it("lets a later full count settle an earlier gap", () => {
    expect(
      homewardCheckpointGap([
        at("departure"),
        at("after_dive_1", { notBackAboard: 1 }),
        at("after_dive_2", { boarded: 8 }),
      ]),
    ).toBeNull();
  });

  it("raises nothing for a list with no after-dive checkpoint, or none at all", () => {
    expect(homewardCheckpointGap([at("departure", { awaiting: 4 })])).toBeNull();
    expect(homewardCheckpointGap([])).toBeNull();
  });

  describe("a last dive nobody counted after a closed one", () => {
    it("is worded as a plan question, still a warning", () => {
      const gap = homewardCheckpointGap([
        at("departure"),
        at("after_dive_1", { boarded: 8 }),
        at("after_dive_2", { awaiting: 8 }),
      ]);
      expect(gap).toEqual({ kind: "not_counted", checkpoint: "after_dive_2" });
      if (!gap) throw new Error("expected a gap");
      expect(plannedDivesWithout(gap)).toBe(1);
    });

    it("stays a head-count warning once anybody is counted there", () => {
      expect(
        homewardCheckpointGap([
          at("departure"),
          at("after_dive_1", { boarded: 8 }),
          at("after_dive_2", { awaiting: 8, crew: [{ id: "dm", state: "boarded" }] }),
        ]),
      ).toEqual({ kind: "unmarked", checkpoint: "after_dive_2", divers: 8, crew: 0, missing: 0 });
    });

    it("stays a head-count warning when somebody is recorded missing there", () => {
      const gapWith = (counts: Parameters<typeof at>[1]) =>
        homewardCheckpointGap([
          at("departure"),
          at("after_dive_1", { boarded: 8 }),
          at("after_dive_2", counts),
        ]);
      expect(gapWith({ boarded: 1, notBackAboard: 1, awaiting: 6 })).toMatchObject({
        kind: "unmarked",
        missing: 1,
      });
      expect(gapWith({ notBackAboard: 1, awaiting: 7 })).toMatchObject({
        kind: "unmarked",
        missing: 1,
      });
    });

    it("raises nothing when nobody is owed a count there", () => {
      expect(
        homewardCheckpointGap([
          at("departure", { notBoarded: 8 }),
          at("after_dive_1", { notBoarded: 8 }),
          at("after_dive_2", { notBoarded: 8 }),
        ]),
      ).toBeNull();
    });

    it("stays a head-count warning when the dive before is open too", () => {
      expect(
        homewardCheckpointGap([
          at("departure"),
          at("after_dive_1", { boarded: 7, awaiting: 1 }),
          at("after_dive_2", { awaiting: 8 }),
        ]),
      ).toMatchObject({ kind: "unmarked", divers: 8 });
    });

    it("never offers a one-dive trip a plan of none", () => {
      expect(
        homewardCheckpointGap([
          at("departure", { boarded: 8 }),
          at("after_dive_1", { awaiting: 8 }),
        ]),
      ).toMatchObject({ kind: "unmarked", divers: 8 });
    });
  });
});

describe("isHomewardStage", () => {
  it("is the two words that say the diving is over", () => {
    expect(isHomewardStage("heading_in")).toBe(true);
    expect(isHomewardStage("home")).toBe(true);
    expect(isHomewardStage("surface")).toBe(false);
    expect(isHomewardStage("boarding")).toBe(false);
  });
});

describe("laterCheckpointMissing (issue #4067)", () => {
  const named = (
    checkpoint: RollCallCheckpoint,
    counts: Parameters<typeof at>[1],
    missing: string[] = [],
  ) => ({
    ...at(checkpoint, counts),
    divers: missing.map((fullName) => ({
      fullName,
      rollCall: { state: "not_boarded" as const },
    })),
    crew: [],
  });

  it("names who is not back aboard at a later count the printed sheet predates", () => {
    const manifests = [
      named("departure", { boarded: 8 }),
      named("after_dive_1", { boarded: 8 }),
      named("after_dive_2", { boarded: 7, notBackAboard: 1 }, ["Theo Lind"]),
    ];
    expect(laterCheckpointMissing(manifests, "after_dive_1")).toEqual({
      checkpoint: "after_dive_2",
      names: ["Theo Lind"],
      unmarked: 0,
    });
  });

  it("keeps naming someone missing at dive 2 until a later count marks them aboard", () => {
    const aboard = {
      bookingId: "seat-meera",
      fullName: "Meera Iyer",
      rollCall: { state: "boarded" as const },
    };
    const theo = (state: "boarded" | "not_boarded") => ({
      bookingId: "seat-theo",
      fullName: "Theo Lind",
      rollCall: { state },
    });
    const base = (
      cp: RollCallCheckpoint,
      counts: Parameters<typeof at>[1],
      divers: Named["divers"],
    ) => ({
      ...at(cp, counts),
      divers,
      crew: [],
    });
    // After dive 3 is half counted: Meera tapped aboard, Theo not marked yet.
    const half = [
      base("departure", { boarded: 2 }, [aboard, theo("boarded")]),
      base("after_dive_1", { boarded: 2 }, [aboard, theo("boarded")]),
      base("after_dive_2", { boarded: 1, notBackAboard: 1 }, [aboard, theo("not_boarded")]),
      base("after_dive_3", { boarded: 1, awaiting: 1 }, [
        aboard,
        { bookingId: "seat-theo", fullName: "Theo Lind" },
      ]),
    ];
    expect(laterCheckpointMissing(half, "after_dive_1")).toEqual({
      checkpoint: "after_dive_3",
      names: ["Theo Lind"],
      unmarked: 1,
    });
    const done = [
      ...half.slice(0, 3),
      base("after_dive_3", { boarded: 2 }, [aboard, theo("boarded")]),
    ];
    expect(laterCheckpointMissing(done, "after_dive_1")).toBeNull();
  });

  it("reports divers not marked yet at the newest count", () => {
    const manifests = [
      named("departure", { boarded: 8 }),
      named("after_dive_1", { boarded: 8 }),
      named("after_dive_2", { boarded: 3, awaiting: 5 }),
    ];
    expect(laterCheckpointMissing(manifests, "after_dive_1")).toEqual({
      checkpoint: "after_dive_2",
      names: [],
      unmarked: 5,
    });
  });

  it("says nothing at the latest checkpoint, or when the later count has everyone", () => {
    const manifests = [
      named("departure", { boarded: 8 }),
      named("after_dive_1", { boarded: 7, notBackAboard: 1 }, ["Theo Lind"]),
      named("after_dive_2", { boarded: 8 }),
    ];
    expect(laterCheckpointMissing(manifests, "after_dive_2")).toBeNull();
    expect(laterCheckpointMissing(manifests, "after_dive_1")).toBeNull();
  });

  it("reads a sheet printed at the dock against the counts after it", () => {
    const manifests = [
      named("departure", { boarded: 1 }),
      named("after_dive_1", { notBackAboard: 1 }, ["Theo Lind"]),
    ];
    expect(laterCheckpointMissing(manifests, "departure")).toEqual({
      checkpoint: "after_dive_1",
      names: ["Theo Lind"],
      unmarked: 0,
    });
  });

  it("reports even one diver not marked yet", () => {
    const manifests = [
      named("departure", { boarded: 8 }),
      named("after_dive_1", { boarded: 7, awaiting: 1 }),
    ];
    expect(laterCheckpointMissing(manifests, "departure")).toMatchObject({ unmarked: 1 });
    expect(laterCheckpointMissing(manifests, "after_dive_1")).toBeNull();
    expect(laterCheckpointMissing(manifests, "after_dive_4")).toBeNull();
  });

  it("ignores a later checkpoint nobody has counted yet", () => {
    const manifests = [
      named("departure", { boarded: 8 }),
      named("after_dive_1", { boarded: 8 }),
      named("after_dive_2", { awaiting: 8 }),
    ];
    expect(laterCheckpointMissing(manifests, "after_dive_1")).toBeNull();
  });
});
