import { describe, expect, it } from "vitest";
import { type MonthDeparture, monthSeats, scheduleMonthWeeks } from "./schedule-month";

function departure(day: string, time: string, booked: number, capacity: number): MonthDeparture {
  return {
    tripId: `${day}-${time}`,
    title: `Reef ${time}`,
    startsAt: new Date(`${day}T${time}:00Z`),
    day,
    booked,
    capacity,
  };
}

describe("scheduleMonthWeeks", () => {
  it("draws March 2027 as Monday-first weeks, squared with the days around it", () => {
    const weeks = scheduleMonthWeeks({ year: 2027, month: 3 }, []);
    // March 1, 2027 is a Monday and the 31st a Wednesday: five rows.
    expect(weeks).toHaveLength(5);
    expect(weeks[0]?.[0]?.day).toBe("2027-03-01");
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[4]?.map((cell) => cell.outside)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it("starts on the Monday before the 1st", () => {
    // February 1, 2026 is a Sunday.
    const weeks = scheduleMonthWeeks({ year: 2026, month: 2 }, []);
    expect(weeks[0]?.[0]).toMatchObject({ day: "2026-01-26", outside: true });
    expect(weeks[0]?.[6]).toMatchObject({ day: "2026-02-01", outside: false });
  });

  it("puts each departure on its shop day in time order, and sums the day's seats", () => {
    const afternoon = departure("2027-03-13", "14:00", 6, 12);
    const morning = departure("2027-03-13", "08:00", 12, 12);
    const weeks = scheduleMonthWeeks({ year: 2027, month: 3 }, [afternoon, morning]);
    const saturday = weeks.flat().find((cell) => cell.day === "2027-03-13");
    expect(saturday?.departures.map((d) => d.tripId)).toEqual([morning.tripId, afternoon.tripId]);
    expect(saturday).toMatchObject({ booked: 18, capacity: 24 });
    expect(monthSeats(weeks)).toEqual({ booked: 18, capacity: 24 });
  });

  it("leaves a departure off a day outside the month", () => {
    const weeks = scheduleMonthWeeks({ year: 2027, month: 3 }, [
      departure("2027-04-02", "08:00", 4, 10),
    ]);
    expect(monthSeats(weeks)).toEqual({ booked: 0, capacity: 0 });
  });
});
