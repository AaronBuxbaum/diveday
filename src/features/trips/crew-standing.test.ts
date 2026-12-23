import { describe, expect, it } from "vitest";
import { crewStanding } from "./crew-standing";

type Input = Parameters<typeof crewStanding>[0];

const trip: Input["trip"] = {
  startsAt: new Date("2026-06-10T12:00:00Z"),
  endsAt: new Date("2026-06-10T16:00:00Z"),
  course: null,
  diveMode: "boat",
  bookedDivers: 9,
  selfGuided: false,
};
const shop = { timezone: "America/New_York", diversPerDivemaster: 4, crewScheduleEnabled: true };
const staff = placeholders<Input["staff"]>([
  { person: { id: "ana", fullName: "Ana" }, roles: ["divemaster"] },
  { person: { id: "bo", fullName: "Bo" }, roles: ["divemaster"] },
]);

function placeholders<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value));
}

const standing = (over: Partial<Input> = {}) =>
  crewStanding({
    trip,
    shop,
    staff,
    crewAssignments: [{ personId: "ana", tripRole: null }],
    credentials: new Map(),
    ...over,
  });

describe("crewStanding", () => {
  it("counts only the staff rostered on this departure", () => {
    const { assignedCrew, crew } = standing();
    expect(assignedCrew.map((entry) => entry.person.id)).toEqual(["ana"]);
    expect(crew.inWaterCrew).toEqual(crew.rosterInWaterCrew);
    expect(crew.lapsedCrew).toEqual([]);
    expect(crew.unverifiedCrew).toEqual([]);
  });

  it("says the crew is short of the shop's own target, and never on a self-guided departure", () => {
    expect(standing().crew.ratioGap).not.toEqual({ code: "none" });
    expect(standing({ trip: { ...trip, selfGuided: true } }).crew.ratioGap).toEqual({
      code: "none",
    });
    expect(standing({ trip: { ...trip, bookedDivers: 4 } }).crew.ratioGap).toEqual({
      code: "none",
    });
  });

  it("names whoever a lapsed rating takes out of the supervision count", () => {
    const { crew } = standing({
      credentials: new Map([
        ["ana", [{ kind: "divemaster_rating", issuedAt: "2020-01-01", renewsAt: "2026-06-09" }]],
      ]),
    });
    expect(crew.lapsedCrew).toEqual([{ personId: "ana", fullName: "Ana" }]);
    expect(crew.inWaterCrew).not.toEqual(crew.rosterInWaterCrew);
  });

  it("names whoever was rated only after the first dive day", () => {
    const { crew } = standing({
      credentials: new Map([
        ["ana", [{ kind: "divemaster_rating", issuedAt: "2026-06-11", renewsAt: null }]],
      ]),
    });
    expect(crew.unverifiedCrew).toEqual([{ personId: "ana", fullName: "Ana" }]);
  });
});
