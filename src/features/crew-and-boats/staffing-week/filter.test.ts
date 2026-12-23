import { describe, expect, it } from "vitest";
import { filterStaffWeek, staffSchedulePerson } from "./filter";
import { staffWeek } from "./rules";
import { MONDAY, person, THURSDAY, TZ } from "./rules.test-support";

describe("staff schedule scope", () => {
  const input = { viewerId: "me-id", staffIds: ["me-id", "other"], canManage: false };
  it("offers full shop and own schedules to staff", () => {
    expect(staffSchedulePerson(input)).toBeNull();
    expect(staffSchedulePerson({ ...input, requested: "all" })).toBeNull();
    expect(staffSchedulePerson({ ...input, requested: "me" })).toBe("me-id");
  });
  it("only lets managers select a person in this shop's live roster", () => {
    expect(staffSchedulePerson({ ...input, requested: "other" })).toBe("me-id");
    expect(staffSchedulePerson({ ...input, requested: "other", canManage: true })).toBe("other");
    expect(staffSchedulePerson({ ...input, requested: "foreign", canManage: true })).toBe("me-id");
  });
  it("filters both screen and paper without changing the source week", () => {
    const week = staffWeek({
      people: [
        person({ personId: "me-id", name: "Keiko Tanaka" }),
        person({ personId: "other", name: "Sal Moretti" }),
      ],
      gaps: [
        {
          tripId: "gap",
          title: "Spiegel Grove",
          gap: "uncrewed_departure",
          meetings: [
            {
              startsAt: new Date("2026-08-24T17:00:00.000Z"),
              endsAt: new Date("2026-08-24T21:00:00.000Z"),
            },
          ],
        },
      ],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
    });
    expect(week.gapDays[0]?.gaps).toHaveLength(1);
    expect(filterStaffWeek(week, null)).toBe(week);
    const own = filterStaffWeek(week, "me-id");
    expect(own.people.map(({ personId }) => personId)).toEqual(["me-id"]);
    expect(own.hasGaps).toBe(false);
    expect(own.gapDays[0]?.gaps).toEqual([]);
    expect(week.people).toHaveLength(2);
    expect(week.hasGaps).toBe(true);
  });
});
