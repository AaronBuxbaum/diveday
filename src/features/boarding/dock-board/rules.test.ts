import { describe, expect, it } from "vitest";
import type { TripStage } from "@/lib/trips/trip-stages";
import { boardDepartureStage, boardName, boardNamesShown, boardRoster } from "./rules";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 4, hour, minute));

describe("boardName: first name and last initial, nothing more", () => {
  it.each([
    ["Rob Keller", "Rob K."],
    ["Nadia  Petrova ", "Nadia P."],
    ["Ana María de la Cruz", "Ana C."],
    ["Cher", "Cher"],
    ["  Émile Ødegaard", "Émile Ø."],
    ["ana lópez", "ana L."],
  ])("%j → %j", (full, shown) => {
    expect(boardName(full)).toBe(shown);
  });
});

describe("boardRoster", () => {
  it("says ready or see the desk, never why, and sorts by the name shown", () => {
    const roster = boardRoster([
      { id: "n", fullName: "Nadia Petrova", status: "blocked" },
      { id: "r", fullName: "Rob Keller", status: "ready" },
      { id: "a", fullName: "Ana Lopez", status: "ready" },
    ]);
    expect(roster.people).toEqual([
      { id: "a", name: "Ana L.", mark: "ready" },
      { id: "n", name: "Nadia P.", mark: "see_desk" },
      { id: "r", name: "Rob K.", mark: "ready" },
    ]);
    expect(roster.ready).toBe(2);
    expect(roster.seeDesk).toBe(1);
    expect(JSON.stringify(roster)).not.toMatch(/blocked|waiver|medical|card/i);
  });
});

describe("boardDepartureStage: the crew's tap, never the clock alone", () => {
  const UTC = "UTC";
  const trip = {
    startsAt: at(8),
    endsAt: at(12),
    cancelled: false,
    held: false,
    tap: null,
    timeZone: UTC,
  };
  const tap = (stage: TripStage, hour: number, minute = 0) => ({
    stage,
    recordedAt: at(hour, minute),
  });

  it("is scheduled before its time, and through the hour of grace when nobody tapped", () => {
    expect(boardDepartureStage(trip, at(7))).toBe("scheduled");
    expect(boardDepartureStage(trip, at(8))).toBe("scheduled");
    expect(boardDepartureStage(trip, at(8, 59))).toBe("scheduled");
  });

  it("says boarding only when the crew tapped Boarding", () => {
    const boarding = { ...trip, tap: tap("boarding", 7, 40) };
    expect(boardDepartureStage(boarding, at(7, 45))).toBe("boarding");
    expect(boardDepartureStage(boarding, at(8, 30))).toBe("boarding");
  });

  it("says out on the water on an at-sea tap, even before the clock would", () => {
    expect(boardDepartureStage({ ...trip, tap: tap("underway", 7, 55) }, at(8))).toBe("out");
    expect(boardDepartureStage({ ...trip, tap: tap("surface", 8, 20) }, at(8, 30))).toBe("out");
  });

  it("says out once the departure counts as sailed, a Boarding nobody followed up included", () => {
    expect(boardDepartureStage(trip, new Date(at(8).getTime() + HOUR))).toBe("out");
    expect(
      boardDepartureStage(
        { ...trip, tap: tap("boarding", 7, 40) },
        new Date(at(8).getTime() + HOUR),
      ),
    ).toBe("out");
  });

  it("drops off once the crew says Home, or an hour past its return", () => {
    expect(boardDepartureStage({ ...trip, tap: tap("home", 11, 30) }, at(11, 31))).toBe("gone");
    expect(boardDepartureStage(trip, new Date(at(12).getTime() + HOUR))).toBe("gone");
  });

  it("says cancelled for a cancelled departure until its day would have ended", () => {
    expect(boardDepartureStage({ ...trip, cancelled: true }, at(7))).toBe("cancelled");
    expect(boardDepartureStage({ ...trip, cancelled: true }, at(13, 30))).toBe("gone");
  });

  it("says weather hold over scheduled and boarding, never over a boat already out", () => {
    const held = { ...trip, held: true };
    expect(boardDepartureStage(held, at(7))).toBe("held");
    expect(boardDepartureStage({ ...held, tap: tap("boarding", 7, 40) }, at(7, 45))).toBe("held");
    expect(boardDepartureStage({ ...held, tap: tap("underway", 8, 5) }, at(8, 10))).toBe("out");
  });

  it("reads a course's day two by that day's meeting window", () => {
    const course = {
      ...trip,
      startsAt: at(8),
      endsAt: new Date(at(12).getTime() + 2 * DAY),
      meetingWindows: [
        { startsAt: at(8), endsAt: at(12) },
        {
          startsAt: new Date(at(8).getTime() + 2 * DAY),
          endsAt: new Date(at(12).getTime() + 2 * DAY),
        },
      ],
    };
    const dayTwo = (hour: number) => new Date(at(hour).getTime() + 2 * DAY);
    expect(boardDepartureStage(course, dayTwo(7))).toBe("scheduled");
    expect(
      boardDepartureStage(
        { ...course, tap: { stage: "underway" as const, recordedAt: dayTwo(8) } },
        dayTwo(9),
      ),
    ).toBe("out");
    expect(boardDepartureStage(course, dayTwo(14))).toBe("gone");
  });
});

describe("boardNamesShown", () => {
  it("keeps names until the boat has sailed or the day is cancelled", () => {
    expect(boardNamesShown("scheduled")).toBe(true);
    expect(boardNamesShown("boarding")).toBe(true);
    expect(boardNamesShown("held")).toBe(true);
    expect(boardNamesShown("out")).toBe(false);
    expect(boardNamesShown("cancelled")).toBe(false);
  });
});
