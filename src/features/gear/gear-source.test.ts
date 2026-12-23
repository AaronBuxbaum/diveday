import { describe, expect, it } from "vitest";
import type { RentableItemKind } from "@/lib/gear/rentals";
import { changeGearPlan, type GearRules, gearPlanOf, rentedKindsOf } from "./gear-source";

const rules: GearRules = {
  everythingKinds: new Set<RentableItemKind>(["bcd", "fins"]),
  suitOffered: true,
  ownSuit: "own_wetsuit",
  rentedSuit: "rents_wetsuit",
};
const everything = gearPlanOf(rules, rules.everythingKinds, "rents_wetsuit");

describe("changeGearPlan", () => {
  it("clears the ticks and the rented suit for a diver bringing their own", () => {
    const own = changeGearPlan(rules, everything, { type: "sourceAnswered", source: "own" });
    expect(own).toEqual({ source: "own", kinds: new Set(), suit: "own_wetsuit" });
    expect(rentedKindsOf(own).size).toBe(0);
  });

  it("keeps the ticks for a diver who answers some of it", () => {
    const some = changeGearPlan(rules, everything, { type: "sourceAnswered", source: "some" });
    expect(some).toEqual({ ...everything, source: "some" });
  });

  it("moves the answer with the ticks and the suit", () => {
    const without = changeGearPlan(rules, everything, {
      type: "kindTicked",
      kind: "fins",
      on: false,
    });
    expect(without.source).toBe("some");
    const back = changeGearPlan(rules, without, { type: "kindTicked", kind: "fins", on: true });
    expect(back).toEqual(everything);
    const ownSuit = changeGearPlan(rules, back, { type: "suitChosen", suit: "own_wetsuit" });
    expect(ownSuit.source).toBe("some");
  });

  it("asks for no suit where the shop offers none", () => {
    const plan = gearPlanOf({ ...rules, suitOffered: false }, rules.everythingKinds, "own_wetsuit");
    expect(plan.source).toBe("everything");
  });
});

it("counts a rented suit among the rented kinds", () => {
  expect([...rentedKindsOf(everything)].sort()).toEqual(["bcd", "fins", "wetsuit"]);
});
