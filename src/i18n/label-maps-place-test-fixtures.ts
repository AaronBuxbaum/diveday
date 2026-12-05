import { CARDINAL_DIRECTIONS } from "@/lib/sites/marine-forecast";
import { compassText } from "./compass-labels";
import { codeRows, type LabelMapCase } from "./label-map-test-fixtures";
import { diverTranslator } from "./messages";
import { staffTranslator } from "./staff-messages";
import { CURATED_TIMEZONE_KEYS, TIMEZONE_GROUP_KEYS } from "./timezone-picker-labels";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

/** Label maps that name a place or a direction: compass points and time zones. */
export const PLACE_LABEL_MAP_CASES: readonly LabelMapCase[] = [
  {
    module: "compass-labels.ts",
    map: "COMPASS_KEYS",
    // Private, and the reason the module exists: five of the eight letters are
    // the same in Spanish and three are not (O, SO, NO), so the table's
    // es-ES assertion is the one that would have caught `.toUpperCase()`
    // standing in for a lookup.
    rows: codeRows(CARDINAL_DIRECTIONS, (locale, code) =>
      compassText(staffTranslator(locale), code),
    ),
  },
  {
    module: "timezone-picker-labels.ts",
    map: "TIMEZONE_GROUP_KEYS",
    rows: codeRows(keysOf(TIMEZONE_GROUP_KEYS), (locale, group) =>
      diverTranslator(locale)(TIMEZONE_GROUP_KEYS[group]),
    ),
  },
  {
    module: "timezone-picker-labels.ts",
    map: "CURATED_TIMEZONE_KEYS",
    rows: codeRows(keysOf(CURATED_TIMEZONE_KEYS), (locale, zone) =>
      diverTranslator(locale)(CURATED_TIMEZONE_KEYS[zone]),
    ),
  },
];

/** The place codes whose words Spanish writes the same way. */
export const PLACE_SAME_IN_BOTH: readonly (readonly [string, string])[] = [
  // The five compass points Spanish spells with the same letter. The three it
  // does not — O, SO, NO — are the whole reason `compass-labels.ts` exists, so
  // they are deliberately absent from this list and asserted as different.
  ["COMPASS_KEYS.n", "same letter on both compasses"],
  ["COMPASS_KEYS.ne", "same letters on both compasses"],
  ["COMPASS_KEYS.e", "same letter on both compasses"],
  ["COMPASS_KEYS.se", "same letters on both compasses"],
  ["COMPASS_KEYS.s", "same letter on both compasses"],
  // Pinned time-zone shortcuts named for a place Spanish spells the same way.
  ...[
    "America/Cancun",
    "America/Tegucigalpa",
    "Asia/Bangkok",
    "Asia/Manila",
    "Pacific/Auckland",
  ].map(
    (zone) =>
      [`CURATED_TIMEZONE_KEYS.${zone}`, "a place name, the same in both languages"] as const,
  ),
];
