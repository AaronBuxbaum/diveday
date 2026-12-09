import type { BoatList } from "@/features/groups/group-list";
import type { DiverTranslator } from "@/i18n/messages";
import {
  DIVER_CERTIFICATION_AGENCY_KEYS,
  DIVER_CERTIFICATION_LEVEL_KEYS,
} from "@/i18n/readiness-labels";
import { formatCalendarMonth } from "@/lib/time/calendar-date";
import { GEAR_KEYS } from "../../_group/group-words";

type BoatDiver = BoatList["divers"][number];

/**
 * **One diver as the boat reads them**, cell by cell: the page's table and
 * the CSV are built from the same words so the two cannot disagree. A blank
 * answer is a dash, so a gap reads as a gap and never as a missing column.
 */
export function boatListCells(diver: BoatDiver, t: DiverTranslator, locale: string) {
  const none = "—";
  const card = [
    diver.cardAgency ? t(DIVER_CERTIFICATION_AGENCY_KEYS[diver.cardAgency]) : null,
    diver.cardLevel ? t(DIVER_CERTIFICATION_LEVEL_KEYS[diver.cardLevel]) : null,
    diver.cardNumber ? `#${diver.cardNumber}` : null,
  ].filter(Boolean);
  const gear =
    diver.rents === null
      ? none
      : diver.rents.length === 0
        ? t("groupList.boat.ownGear")
        : diver.rents
            .flatMap((kind) => {
              const key = GEAR_KEYS[kind];
              return key ? [t(key)] : [];
            })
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
