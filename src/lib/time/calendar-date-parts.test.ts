import { describe, expect, it } from "vitest";
import { calendarDateParts } from "./calendar-date-parts";

describe("calendarDateParts", () => {
  it("reads the three numbers of a calendar date", () => {
    expect(calendarDateParts("2026-02-09")).toEqual({ year: 2026, month: 2, day: 9 });
  });

  it("never invents a month or a day the text does not hold", () => {
    expect(calendarDateParts("2026")).toEqual({ year: 2026, month: Number.NaN, day: Number.NaN });
  });
});
