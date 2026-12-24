import {
  isDiver,
  type ParticipantType,
  rentsGear,
  rentsKind,
} from "@/lib/bookings/participant-types";
import {
  checkoutRentableItems,
  type LastGear,
  nitroxAvailableOn,
  quoteRentalFit,
  type RentableItemKind,
  type RentalPricing,
} from "@/lib/gear/rentals";

/** What this departure rents at checkout, the same for every seat. */
export type GearTerms = {
  rentalItems: string[];
  /**
   * The course this departure teaches, or null on an ordinary charter — read for whether it may run
   * on enriched air (`nitroxAvailableOn`), so a course that runs on air has no nitrox box however
   * much nitrox the shop fills, and whether its fee includes any rental kinds, which takes the
   * rental off this step (`checkoutRentableItems`).
   */
  course: { nitroxCompatible: boolean; includedRentalKinds: readonly RentableItemKind[] } | null;
  pricing: RentalPricing;
  plannedDives: number;
};

/** One seat's answer to "Need rental gear?". */
export type GearChoice = {
  wantsGear: boolean;
  kinds: ReadonlySet<RentableItemKind>;
  nitrox: boolean;
};

export function gearOffer(terms: GearTerms, type: ParticipantType) {
  return {
    offered: checkoutRentableItems(terms.rentalItems, terms.course).filter((item) =>
      rentsKind(type, item.kind),
    ),
    nitroxOffered: isDiver(type) && nitroxAvailableOn(terms.rentalItems, terms.course),
  };
}

/** Opt-in, and empty until then, unless this is the diver's own last choice: only what this departure offers. */
export function startingGear(
  terms: GearTerms,
  type: ParticipantType,
  last: LastGear | null,
): GearChoice {
  const { offered, nitroxOffered } = gearOffer(terms, type);
  const kinds = new Set(
    (last?.rentedKinds ?? []).filter((kind) => offered.some((item) => item.kind === kind)),
  );
  const nitrox = Boolean(last?.nitrox) && nitroxOffered;
  return { wantsGear: kinds.size > 0 || nitrox, kinds, nitrox };
}

export function quoteGear(terms: GearTerms, type: ParticipantType, choice: GearChoice) {
  const { offered, nitroxOffered } = gearOffer(terms, type);
  return quoteRentalFit(terms.pricing, {
    rentedKinds: [...choice.kinds],
    offeredKinds: offered.map((item) => item.kind),
    wantsNitrox: nitroxOffered && choice.nitrox,
    plannedDives: terms.plannedDives,
  });
}

/** The party the form is booking: one type a person, held as a group or not, and each seat's gear. */
export type BookingParty = {
  types: ParticipantType[];
  /** "Hold the group": asked for, and in force only while there is a group (`holdsGroup`). */
  hold: boolean;
  /** Only the seats whose gear differs from how they start. */
  gear: Readonly<Record<number, GearChoice>>;
};

export type BookingPartyEvent =
  | { type: "typesChanged"; types: ParticipantType[] }
  | { type: "holdChosen"; hold: boolean }
  | { type: "gearChosen"; index: number; choice: GearChoice };

export type GearStart = { terms: GearTerms; lastGear: LastGear | null };

export function holdsGroup({ types, hold }: Pick<BookingParty, "types" | "hold">): boolean {
  return hold && types.length > 1;
}

/** The seat's gear as it stands; the last trip's gear is the lead's own, so only the first seat starts from it. */
export function gearOf(
  party: BookingParty,
  index: number,
  { terms, lastGear }: GearStart,
): GearChoice {
  return (
    party.gear[index] ??
    startingGear(terms, party.types[index] ?? "diver", index === 0 ? lastGear : null)
  );
}

/** A seat that leaves the party, stops renting or is held with its group gives its picks up. */
export function changeBookingParty(
  start: GearStart,
  party: BookingParty,
  event: BookingPartyEvent,
): BookingParty {
  if (event.type === "gearChosen") {
    return { ...party, gear: { ...party.gear, [event.index]: event.choice } };
  }
  const next =
    event.type === "typesChanged"
      ? { ...party, types: event.types }
      : { ...party, hold: event.hold };
  if (holdsGroup(party) || holdsGroup(next)) return { ...next, gear: {} };
  const gear: Record<number, GearChoice> = {};
  for (const [index, type] of party.types.entries()) {
    const after = next.types[index];
    if (after && rentsGear(type) && rentsGear(after)) gear[index] = gearOf(party, index, start);
  }
  return { ...next, gear };
}

/** What the party's gear adds to the booking. */
export function partyGearCents(party: BookingParty, start: GearStart): number {
  return party.types.reduce(
    (sum, type, index) =>
      rentsGear(type)
        ? sum + quoteGear(start.terms, type, gearOf(party, index, start)).subtotalCents
        : sum,
    0,
  );
}
