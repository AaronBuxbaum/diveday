import type { BoatList } from "@/features/groups/group-list";
import type { DiverTranslator } from "@/i18n/messages";
import { RENTABLE_ITEM_TABLE } from "@/lib/gear/rentable-item-table";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { formatCalendarMonth } from "@/lib/time/calendar-date";

type BoatDiver = BoatList["divers"][number];

/**
 * **One diver as the boat reads them**, cell by cell: the page's table and the CSV are built from
 * the same words so the two cannot disagree.
 */
export function boatListCells(diver: BoatDiver, t: DiverTranslator, locale: string) {
  const none = "—";
  const card = [
    diver.cardAgency ? t(`common.certification.agencies.${diver.cardAgency}`) : null,
    diver.cardLevel ? t(`course.certificationLevels.${diver.cardLevel}`) : null,
    diver.cardNumber ? `#${diver.cardNumber}` : null,
  ].filter(Boolean);
  const gear =
    diver.rents === null
      ? none
      : diver.rents.length === 0
        ? t("groupList.boat.ownGear")
        : diver.rents
            .filter((kind) => isOneOf(keysOf(RENTABLE_ITEM_TABLE), kind))
            .flatMap((kind) =>
              RENTABLE_ITEM_TABLE[kind].groupKit ? [t(RENTABLE_ITEM_TABLE[kind].labelKey)] : [],
            )
            .join(", ");
  const sizes = [
    diver.bcdSize ? t("groupList.boat.size.bcd", { size: diver.bcdSize }) : null,
    diver.wetsuitSize ? t("groupList.boat.size.wetsuit", { size: diver.wetsuitSize }) : null,
    diver.bootSize ? t("groupList.boat.size.boots", { size: diver.bootSize }) : null,
    diver.finSize ? t("groupList.boat.size.fins", { size: diver.finSize }) : null,
    diver.weightPreference
      ? t("groupList.boat.size.weights", { weight: diver.weightPreference })
      : null,
  ].filter(Boolean);
  const emergency = [diver.emergencyName, diver.emergencyPhone].filter(Boolean);
  return {
    name: diver.fullName,
    email: diver.email,
    card: card.length > 0 ? card.join(" · ") : none,
    nitrox:
      diver.nitrox === null ? none : t(diver.nitrox ? "groupList.boat.yes" : "groupList.boat.no"),
    lastDive: diver.lastDiveMonth ? formatCalendarMonth(diver.lastDiveMonth, locale) : none,
    gear,
    sizes: sizes.length > 0 ? sizes.join(" · ") : none,
    emergency: emergency.length > 0 ? emergency.join(" · ") : none,
  };
}

/** The table's columns, in the order the page and the CSV both draw them. */
export const BOAT_COLUMNS = [
  "name",
  "card",
  "nitrox",
  "lastDive",
  "gear",
  "sizes",
  "emergency",
] as const;

export function boatColumnTitle(t: DiverTranslator, column: (typeof BOAT_COLUMNS)[number]) {
  return t(`groupList.boat.column.${column}`);
}
