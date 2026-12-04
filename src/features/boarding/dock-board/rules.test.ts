import { describe, expect, it } from "vitest";
import { boardDepartureStage, boardName, boardRoster } from "./rules";

const HOUR = 60 * 60 * 1000;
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

describe("boardDepartureStage", () => {
  const trip = { startsAt: at(8), endsAt: at(12), cancelled: false };

  it("lists a departure ahead with its names", () => {
    expect(boardDepartureStage(trip, at(7))).toBe("ahead");
  });

  it("is boarding from its scheduled time until it counts as sailed", () => {
    expect(boardDepartureStage(trip, at(7, 59))).toBe("ahead");
    expect(boardDepartureStage(trip, at(8))).toBe("boarding");
    expect(boardDepartureStage(trip, at(8, 59))).toBe("boarding");
  });

  it("says out once it has sailed, and drops off once it is home", () => {
    expect(boardDepartureStage(trip, new Date(at(8).getTime() + HOUR))).toBe("out");
    expect(boardDepartureStage(trip, new Date(at(12).getTime() + HOUR))).toBe("gone");
  });

  it("says cancelled for a cancelled departure until its day would have ended", () => {
    expect(boardDepartureStage({ ...trip, cancelled: true }, at(7))).toBe("cancelled");
    expect(boardDepartureStage({ ...trip, cancelled: true }, at(13, 30))).toBe("gone");
  });
});
