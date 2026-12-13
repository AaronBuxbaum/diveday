import type { WeekPerson } from "./rules";

/** Key Largo. UTC-4 in August, which is what makes the late-evening cases bite. */
export const TZ = "America/New_York";
export const MONDAY = "2026-08-24";
export const THURSDAY = "2026-08-27";

export function person(overrides: Partial<WeekPerson> = {}): WeekPerson {
  return {
    personId: "person-1",
    name: "Keiko Tanaka",
    roles: ["Divemaster"],
    shifts: [],
    crewingTrips: [],
    ...overrides,
  };
}
