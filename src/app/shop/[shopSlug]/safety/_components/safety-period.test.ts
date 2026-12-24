import { describe, expect, it } from "vitest";
import { safetyPeriod } from "./safety-period";

const period = (month: string | undefined, year?: string, earliest: Date | null = FIRST) =>
  safetyPeriod({
    month,
    year,
    earliest,
    today: { year: 2026, month: 7 },
    timeZone: "America/Cancun",
  });
const FIRST = new Date("2024-03-05T12:00:00Z");

describe("safetyPeriod", () => {
  it("reads a month between the shop's first and this one, with the way to each side", () => {
    expect(period("2025-12")).toMatchObject({
      year: null,
      current: { year: 2025, month: 12 },
      isThisMonth: false,
      prevKey: "month=2025-11",
      nextKey: "month=2026-01",
    });
  });

  it.each([
    ["2030-01", { year: 2026, month: 7 }],
    ["2023-01", { year: 2024, month: 3 }],
    ["not-a-month", { year: 2026, month: 7 }],
  ])("holds %s inside the record", (asked, current) => {
    expect(period(asked).current).toEqual(current);
  });

  it("offers nothing past either end", () => {
    expect(period("2024-03").prevKey).toBeNull();
    expect(period("2026-07").nextKey).toBeNull();
    expect(period(undefined, undefined, null)).toMatchObject({ prevKey: null, nextKey: null });
  });

  it("reads a whole year in the shop's zone, and refuses one outside the record", () => {
    const { year, prevKey, nextKey } = period(undefined, "2025");
    expect([year?.number, year?.isThisYear, prevKey, nextKey]).toEqual([
      2025,
      false,
      "year=2024",
      "year=2026",
    ]);
    expect(year?.bounds("America/Cancun")).toEqual({
      from: new Date("2025-01-01T05:00:00Z"),
      to: new Date("2026-01-01T05:00:00Z"),
    });
    for (const refused of ["2023", "2027", "20x5"])
      expect(period(undefined, refused).year).toBeNull();
  });
});
