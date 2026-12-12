import { describe, expect, it } from "vitest";
import type { TrainingMarkState } from "@/lib/training/training-mark";
import { trainingDiveOf } from "./aboard-reads";

const standingMark = (overrides: Partial<Extract<TrainingMarkState, { valid: true }>> = {}) =>
  ({
    valid: true,
    enrollmentBookingId: "enrollment-seat",
    enrollmentTripId: "course-session",
    enrollmentMinorDeclared: false,
    enrollmentCourseTitle: "Advanced Open Water Diver",
    enrollmentCourse: undefined,
    courseInstructorAboard: true,
    ...overrides,
  }) satisfies TrainingMarkState;

describe("trainingDiveOf", () => {
  it("prints a standing mark whose course row could not be read, with no ratio word and a known site", () => {
    expect(trainingDiveOf(standingMark(), false, false)).toEqual({
      courseTitle: "Advanced Open Water Diver",
      instructorAboard: true,
      overRatio: false,
    });
  });

  it("prints nothing for a seat whose identity is held", () => {
    expect(trainingDiveOf(standingMark(), true, false)).toBeNull();
  });

  it("prints nothing for no mark", () => {
    expect(trainingDiveOf(undefined, false, false)).toBeNull();
  });
});
