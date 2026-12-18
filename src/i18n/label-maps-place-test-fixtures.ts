import { codeRows, type LabelMapCase } from "./label-map-test-fixtures";
import { diverTranslator } from "./messages";
import { CURATED_TIMEZONE_KEYS, TIMEZONE_GROUP_KEYS } from "./timezone-picker-labels";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

/** Label maps that name a place or a direction: compass points and time zones. */
export const PLACE_LABEL_MAP_CASES: readonly LabelMapCase[] = [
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
