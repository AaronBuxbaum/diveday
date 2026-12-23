import {
  type offeredRentableItems,
  type RentableItemKind,
  type SuitChoice,
  suitFlags,
} from "@/lib/gear/rentals";

export type GearSource = "own" | "some" | "everything";

export type GearPlan = {
  source: GearSource;
  kinds: ReadonlySet<RentableItemKind>;
  suit: SuitChoice;
};

export type GearRules = {
  everythingKinds: ReadonlySet<RentableItemKind>;
  suitOffered: boolean;
  ownSuit: SuitChoice;
  rentedSuit: SuitChoice;
};

export type GearPlanEvent =
  | { type: "sourceAnswered"; source: GearSource }
  | { type: "suitChosen"; suit: SuitChoice }
  | { type: "kindTicked"; kind: RentableItemKind; on: boolean };

export function gearRules({
  ticked,
  fee,
  suitOptions,
  storedSuit,
}: {
  ticked: ReturnType<typeof offeredRentableItems>;
  fee: ReadonlySet<RentableItemKind>;
  suitOptions: readonly SuitChoice[];
  storedSuit: SuitChoice;
}): GearRules {
  return {
    everythingKinds: new Set(
      ticked.filter((item) => item.defaultRented && !fee.has(item.kind)).map((item) => item.kind),
    ),
    suitOffered: suitOptions.length > 0,
    ownSuit: suitOptions.includes("own_wetsuit") ? "own_wetsuit" : storedSuit,
    rentedSuit:
      suitOptions.find((choice) => choice === "rents_wetsuit" || choice === "rents_drysuit") ??
      storedSuit,
  };
}

export function gearPlanOf(
  rules: GearRules,
  kinds: ReadonlySet<RentableItemKind>,
  suit: SuitChoice,
): GearPlan {
  const { rentsWetsuit, rentsDrysuit } = suitFlags(suit);
  const suitRents = rentsWetsuit || rentsDrysuit;
  if (kinds.size === 0 && !suitRents) return { source: "own", kinds, suit };
  const allTicked = [...rules.everythingKinds].every((kind) => kinds.has(kind));
  const everything = allTicked && (suitRents || !rules.suitOffered);
  return { source: everything ? "everything" : "some", kinds, suit };
}

export function changeGearPlan(rules: GearRules, plan: GearPlan, event: GearPlanEvent): GearPlan {
  switch (event.type) {
    case "sourceAnswered":
      if (event.source === "own") return { source: "own", kinds: new Set(), suit: rules.ownSuit };
      if (event.source === "some") return { ...plan, source: "some" };
      return { source: "everything", kinds: rules.everythingKinds, suit: rules.rentedSuit };
    case "suitChosen":
      return gearPlanOf(rules, plan.kinds, event.suit);
    case "kindTicked": {
      const kinds = new Set(plan.kinds);
      if (event.on) kinds.add(event.kind);
      else kinds.delete(event.kind);
      return gearPlanOf(rules, kinds, plan.suit);
    }
  }
}

export function rentedKindsOf({ kinds, suit }: GearPlan): Set<RentableItemKind> {
  const rented = new Set(kinds);
  const { rentsWetsuit, rentsDrysuit } = suitFlags(suit);
  if (rentsWetsuit) rented.add("wetsuit");
  if (rentsDrysuit) rented.add("drysuit");
  return rented;
}
