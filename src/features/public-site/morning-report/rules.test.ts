import { describe, expect, it } from "vitest";
import { type MorningReportDive, morningReportDays } from "./rules";

const dive = (over: Partial<MorningReportDive>): MorningReportDive => ({
  tripId: "t1",
  diveNumber: 1,
  at: new Date("2026-12-04T14:40:00Z"),
  siteName: "North Wall",
  boatName: "Reef Runner",
  visibility: "25 m",
  current: "Light",
  species: [{ slug: "green-sea-turtle", name: null }],
  ...over,
});

describe("morningReportDays", () => {
  it("groups the crew's records by the shop's own day, newest day and newest dive first", () => {
    const days = morningReportDays(
      [
        dive({ tripId: "a", at: new Date("2026-12-03T15:00:00Z") }),
        dive({ tripId: "b", at: new Date("2026-12-04T13:00:00Z") }),
        dive({ tripId: "c", at: new Date("2026-12-04T16:00:00Z") }),
      ],
      "America/New_York",
    );
    expect(days.map((day) => day.date)).toEqual(["2026-12-04", "2026-12-03"]);
    expect(days[0]?.dives.map((entry) => entry.tripId)).toEqual(["c", "b"]);
  });

  it("puts a dive late in the evening on the shop's day, not the UTC one", () => {
    const [day] = morningReportDays(
      [dive({ at: new Date("2026-12-05T02:30:00Z") })],
      "America/New_York",
    );
    expect(day?.date).toBe("2026-12-04");
  });

  it("leaves out a record that says nothing a diver could read", () => {
    expect(
      morningReportDays(
        [dive({ visibility: null, current: null, species: [] })],
        "America/New_York",
      ),
    ).toEqual([]);
  });

  it("says each species once, in the order the crew wrote them", () => {
    const [day] = morningReportDays(
      [
        dive({
          species: [
            { slug: "green-sea-turtle", name: null },
            { slug: null, name: "Frogfish" },
            { slug: "green-sea-turtle", name: null },
            { slug: null, name: " frogfish " },
          ],
        }),
      ],
      "America/New_York",
    );
    expect(day?.dives[0]?.species).toEqual([
      { slug: "green-sea-turtle", name: null },
      { slug: null, name: "Frogfish" },
    ]);
  });
});
