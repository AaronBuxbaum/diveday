import type { DiverMessageKey } from "@/i18n/messages";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { RentableItemKind } from "./rentals";

type RentableItemRow = {
  packingKey: DiverMessageKey;
  labelKey: DiverMessageKey;
  staffLabelKey: StaffMessageKey;
  groupKit: boolean;
};

export const RENTABLE_ITEM_TABLE = {
  bcd: {
    packingKey: "trip.rentalItems.bcd",
    labelKey: "rental.itemLabels.bcd",
    staffLabelKey: "shared.rentalFit.itemLabels.bcd",
    groupKit: true,
  },
  regulator: {
    packingKey: "trip.rentalItems.regulator",
    labelKey: "rental.itemLabels.regulator",
    staffLabelKey: "shared.rentalFit.itemLabels.regulator",
    groupKit: true,
  },
  wetsuit: {
    packingKey: "trip.rentalItems.wetsuit",
    labelKey: "rental.itemLabels.wetsuit",
    staffLabelKey: "shared.rentalFit.itemLabels.wetsuit",
    groupKit: true,
  },
  mask: {
    packingKey: "trip.rentalItems.mask",
    labelKey: "rental.itemLabels.mask",
    staffLabelKey: "shared.rentalFit.itemLabels.mask",
    groupKit: true,
  },
  fins: {
    packingKey: "trip.rentalItems.fins",
    labelKey: "rental.itemLabels.fins",
    staffLabelKey: "shared.rentalFit.itemLabels.fins",
    groupKit: true,
  },
  weights: {
    packingKey: "trip.rentalItems.weights",
    labelKey: "rental.itemLabels.weights",
    staffLabelKey: "shared.rentalFit.itemLabels.weights",
    groupKit: true,
  },
  dive_computer: {
    packingKey: "trip.rentalItems.diveComputer",
    labelKey: "rental.itemLabels.diveComputer",
    staffLabelKey: "shared.rentalFit.itemLabels.diveComputer",
    groupKit: true,
  },
  gopro: {
    packingKey: "trip.rentalItems.gopro",
    labelKey: "rental.itemLabels.gopro",
    staffLabelKey: "shared.rentalFit.itemLabels.gopro",
    groupKit: false,
  },
  drysuit: {
    packingKey: "trip.rentalItems.drysuit",
    labelKey: "rental.itemLabels.drysuit",
    staffLabelKey: "shared.rentalFit.itemLabels.drysuit",
    groupKit: false,
  },
  hood: {
    packingKey: "trip.rentalItems.hood",
    labelKey: "rental.itemLabels.hood",
    staffLabelKey: "shared.rentalFit.itemLabels.hood",
    groupKit: false,
  },
  gloves: {
    packingKey: "trip.rentalItems.gloves",
    labelKey: "rental.itemLabels.gloves",
    staffLabelKey: "shared.rentalFit.itemLabels.gloves",
    groupKit: false,
  },
  torch: {
    packingKey: "trip.rentalItems.torch",
    labelKey: "rental.itemLabels.torch",
    staffLabelKey: "shared.rentalFit.itemLabels.torch",
    groupKit: false,
  },
  smb: {
    packingKey: "trip.rentalItems.smb",
    labelKey: "rental.itemLabels.smb",
    staffLabelKey: "shared.rentalFit.itemLabels.smb",
    groupKit: false,
  },
} as const satisfies Record<RentableItemKind, RentableItemRow>;
