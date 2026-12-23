import { describe, expect, it } from "vitest";
import { isFaq, isMaterial, isScheduleDay } from "./draft-guards";

describe("saved course drafts", () => {
  it("accepts the rows each editor writes", () => {
    expect(isScheduleDay({ title: "Day 1", items: ["Pool"] })).toBe(true);
    expect(isFaq({ question: "Do I need a mask?", answer: "No." })).toBe(true);
    expect(isMaterial({ name: "eLearning", url: "", note: "" })).toBe(true);
  });

  it("refuses a row an editor could not draw", () => {
    expect(isScheduleDay({ title: "Day 1" })).toBe(false);
    expect(isScheduleDay({ title: "Day 1", items: [1] })).toBe(false);
    expect(isFaq({ question: "Do I need a mask?" })).toBe(false);
    expect(isMaterial(null)).toBe(false);
  });
});
