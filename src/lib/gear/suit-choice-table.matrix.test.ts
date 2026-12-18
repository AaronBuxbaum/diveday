import { describe, expect, it } from "vitest";
import { SUIT_CHOICES, type SuitChoice } from "./rentals";
import { SUIT_CHOICE_TABLE } from "./suit-choice-table";

const MATRIX: Record<SuitChoice, readonly [string, string, string | null]> = {
  own_wetsuit: ["rental.suitChoices.own_wetsuit", "divers.rentalFit.suitChoices.own_wetsuit", null],
  rents_wetsuit: [
    "rental.suitChoices.rents_wetsuit",
    "divers.rentalFit.suitChoices.rents_wetsuit",
    "wetsuit",
  ],
  own_drysuit: ["rental.suitChoices.own_drysuit", "divers.rentalFit.suitChoices.own_drysuit", null],
  rents_drysuit: [
    "rental.suitChoices.rents_drysuit",
    "divers.rentalFit.suitChoices.rents_drysuit",
    "drysuit",
  ],
};

describe("SUIT_CHOICE_TABLE", () => {
  it("has a row for every suit choice and no other", () => {
    expect(Object.keys(SUIT_CHOICE_TABLE)).toEqual([...SUIT_CHOICES]);
  });

  it.each(SUIT_CHOICES)("%s answers the pinned labels and rented kind", (choice) => {
    const row = SUIT_CHOICE_TABLE[choice];
    expect([row.labelKey, row.staffLabelKey, row.rentedKind]).toEqual(MATRIX[choice]);
  });
});
