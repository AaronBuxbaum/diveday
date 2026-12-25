import { describe, expect, it } from "vitest";
import { groupHoldDeadline } from "@/lib/bookings/group-holds";
import { gearPlan } from "./gear-plan";

const now = new Date("2030-01-01T12:00:00Z");
const startsAt = new Date("2030-01-20T12:00:00Z");
const priced = { setCents: 5000, nitroxCents: 1000, perItemCents: {} };
const unpriced = { setCents: null, nitroxCents: null, perItemCents: {} };
const shop = {
  rentalPricing: priced,
  rentalItems: ["bcd", "regulator", "wetsuit", "drysuit", "nitrox", "mask"],
};
const trip = { startsAt, plannedDives: 3, course: null };

const fields: Record<string, unknown> = {};

const base = {
  shop,
  trip,
  partySize: 2,
  partyTypes: ["diver", "snorkeler"] as const,
  fields,
  payAtBooking: true,
  now,
};

describe("gearPlan", () => {
  it("offers no gear step when checkout will not run or nothing is priced", () => {
    expect(gearPlan({ ...base, payAtBooking: false }).offersGearAtCheckout).toBe(false);
    const plan = gearPlan({ ...base, shop: { ...shop, rentalPricing: unpriced } });
    expect(plan.offersGearAtCheckout).toBe(false);
    expect(plan.gearSelections).toEqual([]);
  });

  it("reads each seat's ticks, one suit, nitrox for divers only", () => {
    const plan = gearPlan({
      ...base,
      partyTypes: ["diver", "snorkeler"],
      fields: {
        "gear-0-bcd": "on",
        "gear-0-wetsuit": "on",
        "gear-0-drysuit": "on",
        "nitrox-0": "on",
        "gear-1-bcd": "on",
        "gear-1-wetsuit": "on",
        "gear-1-mask": "on",
        "nitrox-1": "on",
      },
    });
    expect(plan.offersGearAtCheckout).toBe(true);
    expect(plan.plannedDives).toBe(3);
    expect(plan.gearSelections[0]).toEqual({ rentedKinds: ["bcd", "drysuit"], wantsNitrox: true });
    expect(plan.gearSelections[1]?.wantsNitrox).toBe(false);
    expect(plan.gearSelections[1]?.rentedKinds).toEqual(["wetsuit", "mask"]);
  });

  it("sells no gear on a course whose fee includes it", () => {
    const plan = gearPlan({
      ...base,
      trip: { ...trip, course: { includedRentalKinds: ["bcd"], nitroxCompatible: false } },
      fields: { "gear-0-bcd": "on", "nitrox-0": "on" },
    });
    expect(plan.offeredGearItems).toEqual([]);
    expect(plan.rentsAtCheckout).toBe(false);
    expect(plan.nitroxOfferedAtCheckout).toBe(false);
    expect(plan.gearSelections).toEqual([]);
  });

  it("holds a party's seats instead of selling gear when a group hold is asked", () => {
    const plan = gearPlan({ ...base, fields: { groupHold: "on" } });
    expect(plan.groupHold).toBe(true);
    expect(plan.holdUntil).toEqual(groupHoldDeadline(now, startsAt));
    expect(plan.offersGearAtCheckout).toBe(false);
  });

  it("never holds for one seat or an unpaid booking", () => {
    expect(gearPlan({ ...base, partySize: 1, fields: { groupHold: "on" } }).groupHold).toBe(false);
    const unpaid = gearPlan({ ...base, payAtBooking: false, fields: { groupHold: "on" } });
    expect(unpaid.groupHold).toBe(false);
    expect(unpaid.holdUntil).toBeNull();
  });

  it("plans two dives when the trip is unknown", () => {
    expect(gearPlan({ ...base, trip: null }).plannedDives).toBe(2);
  });
});
