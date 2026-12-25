import { describe, expect, it } from "vitest";
import {
  type BookingParty,
  type BookingPartyEvent,
  changeBookingParty,
  type GearStart,
  gearOf,
  partyGearCents,
} from "./booking-party";

const start: GearStart = {
  terms: {
    rentalItems: ["bcd", "fins", "nitrox"],
    course: null,
    pricing: { setCents: null, perItemCents: { bcd: 1_500, fins: 800 }, nitroxCents: 1_200 },
    plannedDives: 2,
  },
  lastGear: { nitrox: true, rentedKinds: ["bcd", "drysuit"] },
};

const party = (types: BookingParty["types"]): BookingParty => ({ types, hold: false, gear: {} });
const following = (from: BookingParty, ...events: BookingPartyEvent[]) =>
  events.reduce((current, event) => changeBookingParty(start, current, event), from);
const withFins = {
  type: "gearChosen",
  index: 1,
  choice: { wantsGear: true, kinds: new Set(["fins"] as const), nitrox: false },
} as const;

describe("a booking party's gear", () => {
  it("starts only the first seat from the last trip, on what this departure offers", () => {
    const two = party(["diver", "diver"]);
    expect(gearOf(two, 0, start)).toEqual({
      wantsGear: true,
      kinds: new Set(["bcd"]),
      nitrox: true,
    });
    expect(gearOf(two, 1, start)).toEqual({ wantsGear: false, kinds: new Set(), nitrox: false });
    expect(partyGearCents(two, start)).toBe(1_500 + 2 * 1_200);
  });

  it("charges a seat that turns snorkeler for no nitrox, and a rider for nothing", () => {
    const snorkeler = following(party(["diver"]), { type: "typesChanged", types: ["snorkeler"] });
    expect(partyGearCents(snorkeler, start)).toBe(0);
    const rider = following(party(["diver"]), { type: "typesChanged", types: ["rider"] });
    expect(partyGearCents(rider, start)).toBe(0);
  });

  it("charges nitrox by the dive on a course that includes the gear", () => {
    const onCourse: GearStart = {
      ...start,
      terms: {
        ...start.terms,
        course: { nitroxCompatible: true, includedRentalKinds: ["bcd", "fins"] },
      },
    };
    expect(partyGearCents(party(["diver"]), onCourse)).toBe(2 * 1_200);
  });

  it("keeps the others' picks when a seat joins, and forgets a seat that leaves", () => {
    const joined = following(party(["rider", "diver"]), withFins, {
      type: "typesChanged",
      types: ["rider", "diver", "diver"],
    });
    expect(partyGearCents(joined, start)).toBe(800);
    const returned = following(
      joined,
      { type: "typesChanged", types: ["rider"] },
      { type: "typesChanged", types: ["rider", "diver"] },
    );
    expect(partyGearCents(returned, start)).toBe(0);
  });

  it("forgets every pick once the group is held, however the hold ends", () => {
    const picked = following(party(["rider", "diver"]), withFins, {
      type: "holdChosen",
      hold: true,
    });
    expect(picked.gear).toEqual({});
  });
});
