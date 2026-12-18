import { describe, expect, it } from "vitest";
import { RENTABLE_ITEM_TABLE } from "./rentable-item-table";
import { RENTABLE_ITEMS, type RentableItemKind } from "./rentals";

const MATRIX: Record<RentableItemKind, readonly [string, string, string, boolean]> = {
  bcd: ["trip.rentalItems.bcd", "rental.itemLabels.bcd", "shared.rentalFit.itemLabels.bcd", true],
  regulator: [
    "trip.rentalItems.regulator",
    "rental.itemLabels.regulator",
    "shared.rentalFit.itemLabels.regulator",
    true,
  ],
  wetsuit: [
    "trip.rentalItems.wetsuit",
    "rental.itemLabels.wetsuit",
    "shared.rentalFit.itemLabels.wetsuit",
    true,
  ],
  mask: [
    "trip.rentalItems.mask",
    "rental.itemLabels.mask",
    "shared.rentalFit.itemLabels.mask",
    true,
  ],
  fins: [
    "trip.rentalItems.fins",
    "rental.itemLabels.fins",
    "shared.rentalFit.itemLabels.fins",
    true,
  ],
  weights: [
    "trip.rentalItems.weights",
    "rental.itemLabels.weights",
    "shared.rentalFit.itemLabels.weights",
    true,
  ],
  dive_computer: [
    "trip.rentalItems.diveComputer",
    "rental.itemLabels.diveComputer",
    "shared.rentalFit.itemLabels.diveComputer",
    true,
  ],
  gopro: [
    "trip.rentalItems.gopro",
    "rental.itemLabels.gopro",
    "shared.rentalFit.itemLabels.gopro",
    false,
  ],
  drysuit: [
    "trip.rentalItems.drysuit",
    "rental.itemLabels.drysuit",
    "shared.rentalFit.itemLabels.drysuit",
    false,
  ],
  hood: [
    "trip.rentalItems.hood",
    "rental.itemLabels.hood",
    "shared.rentalFit.itemLabels.hood",
    false,
  ],
  gloves: [
    "trip.rentalItems.gloves",
    "rental.itemLabels.gloves",
    "shared.rentalFit.itemLabels.gloves",
    false,
  ],
  torch: [
    "trip.rentalItems.torch",
    "rental.itemLabels.torch",
    "shared.rentalFit.itemLabels.torch",
    false,
  ],
  smb: ["trip.rentalItems.smb", "rental.itemLabels.smb", "shared.rentalFit.itemLabels.smb", false],
};

describe("RENTABLE_ITEM_TABLE", () => {
  it("has a row for every rentable kind and no other", () => {
    expect(Object.keys(RENTABLE_ITEM_TABLE)).toEqual(RENTABLE_ITEMS.map((item) => item.kind));
  });

  it.each(RENTABLE_ITEMS.map((item) => item.kind))(
    "%s answers the pinned packing word, labels and group kit",
    (kind) => {
      const row = RENTABLE_ITEM_TABLE[kind];
      expect([row.packingKey, row.labelKey, row.staffLabelKey, row.groupKit]).toEqual(MATRIX[kind]);
    },
  );
});
