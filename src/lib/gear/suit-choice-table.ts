import type { DiverMessageKey } from "@/i18n/messages";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { RentableItemKind, SuitChoice } from "./rentals";

type SuitChoiceRow = {
  labelKey: DiverMessageKey;
  staffLabelKey: StaffMessageKey;
  rentedKind: RentableItemKind | null;
};

export const SUIT_CHOICE_TABLE = {
  own_wetsuit: {
    labelKey: "rental.suitChoices.own_wetsuit",
    staffLabelKey: "divers.rentalFit.suitChoices.own_wetsuit",
    rentedKind: null,
  },
  rents_wetsuit: {
    labelKey: "rental.suitChoices.rents_wetsuit",
    staffLabelKey: "divers.rentalFit.suitChoices.rents_wetsuit",
    rentedKind: "wetsuit",
  },
  own_drysuit: {
    labelKey: "rental.suitChoices.own_drysuit",
    staffLabelKey: "divers.rentalFit.suitChoices.own_drysuit",
    rentedKind: null,
  },
  rents_drysuit: {
    labelKey: "rental.suitChoices.rents_drysuit",
    staffLabelKey: "divers.rentalFit.suitChoices.rents_drysuit",
    rentedKind: "drysuit",
  },
} as const satisfies Record<SuitChoice, SuitChoiceRow>;
