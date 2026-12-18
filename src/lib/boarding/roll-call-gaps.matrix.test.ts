import { describe, expect, it } from "vitest";
import type { TodayActionKind } from "@/lib/day/today-kinds";
import {
  AFTER_DIVE_GAP_REASONS,
  ROLL_CALL_GAP_KINDS,
  type RollCallGapReason,
} from "./roll-call-gaps";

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

const REASONS = Object.keys(MATRIX) as RollCallGapReason[];

describe("what every roll-call gap means", () => {
  it("has a row for every reason and a reason for every row", () => {
    expect(Object.keys(ROLL_CALL_GAP_KINDS).sort()).toEqual([...REASONS].sort());
  });

  it.each(REASONS)("%s becomes its own Today row", (reason) => {
    expect(ROLL_CALL_GAP_KINDS[reason]).toBe(MATRIX[reason].todayKind);
  });

  it.each(REASONS)("%s says whether a person may still be in the water", (reason) => {
    expect(AFTER_DIVE_GAP_REASONS.has(reason)).toBe(MATRIX[reason].personMayBeInWater);
  });
});
