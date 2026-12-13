import type { BuddyAlert } from "@/lib/boarding/manifest-types";
import type { PartyLeftReason } from "@/lib/boarding/party-teams";
import type { PersonalGearCode } from "@/lib/sites/diver-planning";
import { COURSE_PERSONAL_GEAR } from "@/lib/training/course-personal-gear";
import type { RecurrenceCadence } from "@/lib/trips/recurrence";
import { buddyAlertText, partyLeftReasonText } from "./buddy-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { diverTranslator } from "./messages";
import { COURSE_PERSONAL_GEAR_STAFF_KEYS, PERSONAL_GEAR_KEYS } from "./packing-labels";
import { recurrenceSummaryText } from "./series-sentences";
import { staffTranslator } from "./staff-messages";

const BUDDY_ALERTS = everyCodeOf<BuddyAlert>({
  separated_dock: true,
  separated_after_dive: true,
  teammate_ashore: true,
});

const PARTY_LEFT_REASONS = everyCodeOf<PartyLeftReason>({
  intro_course: true,
  training_course: true,
  young_child: true,
  minor_age_conflict: true,
  minor_age_unknown: true,
  mixed_ages_unconfirmed: true,
  junior_without_adult: true,
  junior_requirements_unconfirmed: true,
  too_large: true,
});

const PERSONAL_GEAR_CODES = everyCodeOf<PersonalGearCode>({
  mask: true,
  fins: true,
  snorkel: true,
  boots: true,
});

/** A run's three cadences (`src/lib/trips/recurrence.ts`). */
const RECURRENCE_CADENCES = everyCodeOf<RecurrenceCadence>({
  daily: true,
  weekly: true,
  everyNWeeks: true,
});

/**
 * The buddy maps, the two packing maps that ride with them, and the run's
 * cadence map (one fixture file keeps the table file short).
 */
export const BUDDY_LABEL_MAP_CASES: readonly LabelMapCase[] = [
  {
    module: "series-sentences.ts",
    map: "RECURRENCE_CADENCE_KEYS",
    rows: codeRows(RECURRENCE_CADENCES, (locale, cadence) =>
      recurrenceSummaryText(staffTranslator(locale), locale, {
        cadence,
        intervalWeeks: 2,
        weekdays: [1, 4],
        endsOn: null,
      }),
    ),
  },
  {
    module: "buddy-labels.ts",
    map: "BUDDY_ALERT_KEYS",
    rows: codeRows(BUDDY_ALERTS, (locale, alert) => buddyAlertText(staffTranslator(locale), alert)),
  },
  {
    module: "buddy-labels.ts",
    map: "BUDDY_ALERT_NAMED_KEYS",
    rows: codeRows(BUDDY_ALERTS, (locale, alert) =>
      buddyAlertText(staffTranslator(locale), alert, ["Ravi Patel"]),
    ),
  },
  {
    module: "buddy-labels.ts",
    map: "PARTY_LEFT_KEYS",
    rows: codeRows(PARTY_LEFT_REASONS, (locale, reason) =>
      partyLeftReasonText(staffTranslator(locale), reason),
    ),
  },
  {
    module: "packing-labels.ts",
    map: "PERSONAL_GEAR_KEYS",
    rows: codeRows(PERSONAL_GEAR_CODES, (locale, code) =>
      diverTranslator(locale)(PERSONAL_GEAR_KEYS[code]),
    ),
  },
  {
    module: "packing-labels.ts",
    map: "COURSE_PERSONAL_GEAR_STAFF_KEYS",
    rows: codeRows(COURSE_PERSONAL_GEAR, (locale, kind) =>
      staffTranslator(locale)(COURSE_PERSONAL_GEAR_STAFF_KEYS[kind]),
    ),
  },
];
