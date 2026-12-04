import { describe, expect, it } from "vitest";
import { pickBoatDeparture } from "./rules";

const HOUR = 60 * 60 * 1000;
const at = (hour: number) => new Date(Date.UTC(2026, 11, 4, hour));
const departure = (id: string, start: number, end: number, stillOut = false) => ({
  id,
  startsAt: at(start),
  endsAt: at(end),
  stillOut,
});

describe("pickBoatDeparture", () => {
  it("has nothing to open on a day with no departure on this boat", () => {
    expect(pickBoatDeparture([], at(8))).toBeNull();
  });

  it("opens the morning boat before it leaves", () => {
    const day = [departure("am", 8, 12), departure("pm", 13, 17)];
    expect(pickBoatDeparture(day, at(7))?.id).toBe("am");
  });

  it("keeps the boat that is out until an hour after its scheduled return", () => {
    const day = [departure("am", 8, 12), departure("pm", 13, 17)];
    expect(pickBoatDeparture(day, new Date(at(12).getTime() + HOUR / 2))?.id).toBe("am");
  });

  it("moves to the afternoon boat once the morning one is home", () => {
    const day = [departure("am", 8, 12), departure("pm", 13, 17)];
    expect(pickBoatDeparture(day, new Date(at(13).getTime() + 1))?.id).toBe("pm");
  });

  it("opens the day's last boat in the evening, for the wrap-up", () => {
    const day = [departure("pm", 13, 17), departure("am", 8, 12)];
    expect(pickBoatDeparture(day, at(21))?.id).toBe("pm");
  });

  it("stays on a boat the roll call or the crew still has at sea, past the clock's rule", () => {
    const day = [departure("am", 8, 12, true), departure("pm", 13, 17)];
    expect(pickBoatDeparture(day, at(14))?.id).toBe("am");
  });

  it("opens the earliest of two still at sea", () => {
    const day = [departure("pm", 13, 17, true), departure("am", 8, 12, true)];
    expect(pickBoatDeparture(day, at(18))?.id).toBe("am");
  });
});
