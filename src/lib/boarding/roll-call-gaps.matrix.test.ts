import { describe, expect, it } from "vitest";
import type { TodayActionKind } from "@/lib/day/today-kinds";
import { keysOf } from "@/lib/platform/typed-record";
import { ROLL_CALL_GAPS, type RollCallGapReason } from "./roll-call-gaps";

const MATRIX: Record<
  RollCallGapReason,
  { todayKind: TodayActionKind; personMayBeInWater: boolean }
> = {
  missing_diver: { todayKind: "roll_call_missing_diver", personMayBeInWater: true },
  missing_crew: { todayKind: "roll_call_missing_crew", personMayBeInWater: true },
  after_dive_uncounted: { todayKind: "roll_call_unfinished", personMayBeInWater: true },
  crew_uncounted: { todayKind: "roll_call_crew_unfinished", personMayBeInWater: true },
  departure_uncounted: { todayKind: "roll_call_departure_open", personMayBeInWater: false },
  no_roll_call: { todayKind: "roll_call_not_started", personMayBeInWater: false },
};

const REASONS = keysOf(MATRIX);

describe("what every roll-call gap means", () => {
  it("has a row for every reason and a reason for every row", () => {
    expect(Object.keys(ROLL_CALL_GAPS).sort()).toEqual([...REASONS].sort());
  });

  it("holds exactly the matrix, cell for cell", () => {
    expect(ROLL_CALL_GAPS).toEqual(MATRIX);
  });
});
