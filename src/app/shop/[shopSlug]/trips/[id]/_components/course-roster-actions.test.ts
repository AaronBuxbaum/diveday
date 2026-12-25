import { describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("../course-actions", () => {
  const door =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  return {
    certifyDiverFromRosterAction: door("certify"),
    saveCourseNextStepAction: door("next-step"),
    setCourseMaterialsDoneAction: door("materials"),
    markCardProcessedAction: door("processed"),
    setCourseStepDoneAction: door("step"),
  };
});
vi.mock("../training-mark-actions", () => ({
  markTrainingDiveAction: async (...args: unknown[]) => {
    calls.push(["mark", ...args]);
  },
  clearTrainingDiveAction: async (...args: unknown[]) => {
    calls.push(["clear", ...args]);
  },
}));
vi.mock("../elearning-actions", () => ({ elearningCheckAction: async () => {} }));
vi.mock("../referral-actions", () => ({ referralStudentAction: async () => {} }));

const { courseRosterActions, trainingMarkRosterActions } = await import("./course-roster-actions");

describe("courseRosterActions", () => {
  it("offers Certify only to a staffer who may certify, and the rest of teaching to anyone", () => {
    const teacher = courseRosterActions(true, true, "trip-1");
    const crew = courseRosterActions(true, false, "trip-1");
    expect(teacher.certifyDiverAction).toBeTypeOf("function");
    expect(crew.certifyDiverAction).toBeUndefined();
    expect(crew.saveCourseNextStepAction).toBeTypeOf("function");
    expect(crew.markCardProcessedAction).toBeTypeOf("function");
  });

  it("offers nothing off a course session", () => {
    expect(courseRosterActions(false, true, "trip-1")).toEqual({});
  });
});

describe("trainingMarkRosterActions (issue #2275)", () => {
  it("offers mark and clear to a staffer who may configure trips, on a charter", async () => {
    const actions = trainingMarkRosterActions(false, true, "trip-1");
    const form = new FormData();
    await actions.markTrainingDiveAction?.(form);
    await actions.clearTrainingDiveAction?.(form);
    expect(calls).toEqual([
      ["mark", "trip-1", form],
      ["clear", "trip-1", form],
    ]);
  });

  it("offers neither to a captain, nor on a course session", () => {
    expect(trainingMarkRosterActions(false, false, "trip-1")).toEqual({});
    expect(trainingMarkRosterActions(true, true, "trip-1")).toEqual({});
  });
});
