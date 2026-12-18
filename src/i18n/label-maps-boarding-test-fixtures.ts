import type { RollCallLabel } from "@/lib/boarding/manifests";
import { REMINDER_ACTION_CODES } from "@/lib/boarding/readiness-summary";
import type { CertificationCardRowState } from "@/lib/certifications/certification-cards";
import { GUARDIAN_RELATIONSHIPS } from "@/lib/people/guardian";
import { INCIDENT_KINDS, INCIDENT_SEVERITIES } from "@/lib/safety/incident-reports";
import {
  CARD_STATUS_KEYS,
  CERTIFICATION_ROW_STATE_BADGE,
  HELD_CARD_STATUS_KEYS,
} from "./card-labels";
import { DIVER_GUARDIAN_RELATIONSHIP_KEYS } from "./guardian-labels";
import { INCIDENT_KIND_KEYS, INCIDENT_SEVERITY_KEYS } from "./incident-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { rollCallLabelText } from "./manifest-labels";
import { diverTranslator } from "./messages";
import { STAFF_PASSENGER_COUNT_KEYS } from "./participant-labels";
import {
  CERTIFICATION_LEVEL_KEYS,
  DIVER_CERTIFICATION_AGENCY_KEYS,
  DIVER_CERTIFICATION_LEVEL_KEYS,
  SPECIALTY_KEYS,
} from "./readiness-labels";
import { reminderActionText } from "./reminder-labels";
import { staffTranslator } from "./staff-messages";
import { type WaiverRowState, waiverRowStateText } from "./waiver-labels";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

const WAIVER_ROW_STATES = everyCodeOf<WaiverRowState>({
  none: true,
  signed: true,
  lapsed: true,
  guardian_missing: true,
  medical_review: true,
  medical_not_cleared: true,
  failed: true,
  seal_failed: true,
});

const ROLL_CALL_LABELS = everyCodeOf<RollCallLabel>({
  awaiting: true,
  boarded: true,
  not_boarded: true,
  not_boarded_carried: true,
  not_back_aboard: true,
});

export const BOARDING_LABEL_MAP_CASES: readonly LabelMapCase[] = [
  {
    module: "card-labels.ts",
    map: "CARD_STATUS_KEYS",
    rows: codeRows(keysOf(CARD_STATUS_KEYS), (locale, status) =>
      staffTranslator(locale)(CARD_STATUS_KEYS[status]),
    ),
  },
  {
    module: "card-labels.ts",
    map: "HELD_CARD_STATUS_KEYS",
    rows: codeRows(keysOf(HELD_CARD_STATUS_KEYS), (locale, status) =>
      staffTranslator(locale)(HELD_CARD_STATUS_KEYS[status]),
    ),
  },
  {
    module: "card-labels.ts",
    map: "CERTIFICATION_ROW_STATE_BADGE",
    // `verified` is the design's silence — a green pill down every row of the
    // file is noise pretending to be information — so it is pinned as null
    // here rather than skipped.
    rows: codeRows(
      keysOf(CERTIFICATION_ROW_STATE_BADGE),
      (locale, state) => {
        const badge = CERTIFICATION_ROW_STATE_BADGE[state];
        return badge ? staffTranslator(locale)(badge.key) : null;
      },
      ["verified"] satisfies readonly CertificationCardRowState[],
    ),
  },
  {
    module: "incident-labels.ts",
    map: "INCIDENT_KIND_KEYS",
    // `injury` reads "Injury or illness", and `fatality` is its own kind.
    rows: codeRows(INCIDENT_KINDS, (locale, kind) =>
      staffTranslator(locale)(INCIDENT_KIND_KEYS[kind]),
    ),
  },
  {
    module: "incident-labels.ts",
    map: "INCIDENT_SEVERITY_KEYS",
    rows: codeRows(INCIDENT_SEVERITIES, (locale, severity) =>
      staffTranslator(locale)(INCIDENT_SEVERITY_KEYS[severity]),
    ),
  },
  {
    module: "guardian-labels.ts",
    map: "DIVER_GUARDIAN_RELATIONSHIP_KEYS",
    rows: codeRows(GUARDIAN_RELATIONSHIPS, (locale, relationship) =>
      diverTranslator(locale)(DIVER_GUARDIAN_RELATIONSHIP_KEYS[relationship]),
    ),
  },
  {
    module: "manifest-labels.ts",
    map: "ROLL_CALL_STATE_KEYS",
    rows: codeRows(ROLL_CALL_LABELS, (locale, label) =>
      rollCallLabelText(staffTranslator(locale), label),
    ),
  },
  {
    module: "staff-participant-labels.ts",
    map: "STAFF_PASSENGER_COUNT_KEYS",
    rows: codeRows(keysOf(STAFF_PASSENGER_COUNT_KEYS), (locale, type) =>
      staffTranslator(locale)(STAFF_PASSENGER_COUNT_KEYS[type], { count: 2 }),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "CERTIFICATION_LEVEL_KEYS",
    rows: codeRows(keysOf(CERTIFICATION_LEVEL_KEYS), (locale, level) =>
      staffTranslator(locale)(CERTIFICATION_LEVEL_KEYS[level]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "DIVER_CERTIFICATION_LEVEL_KEYS",
    rows: codeRows(keysOf(DIVER_CERTIFICATION_LEVEL_KEYS), (locale, level) =>
      diverTranslator(locale)(DIVER_CERTIFICATION_LEVEL_KEYS[level]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "SPECIALTY_KEYS",
    rows: codeRows(keysOf(SPECIALTY_KEYS), (locale, specialty) =>
      staffTranslator(locale)(SPECIALTY_KEYS[specialty]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "DIVER_CERTIFICATION_AGENCY_KEYS",
    rows: codeRows(keysOf(DIVER_CERTIFICATION_AGENCY_KEYS), (locale, agency) =>
      diverTranslator(locale)(DIVER_CERTIFICATION_AGENCY_KEYS[agency]),
    ),
  },
  {
    module: "reminder-labels.ts",
    map: "REMINDER_ACTION_KEYS",
    rows: codeRows(REMINDER_ACTION_CODES, (locale, code) =>
      reminderActionText(diverTranslator(locale), code),
    ),
  },
  {
    module: "waiver-labels.ts",
    map: "WAIVER_STATUS_KEYS",
    rows: codeRows(WAIVER_ROW_STATES, (locale, state) =>
      waiverRowStateText(staffTranslator(locale), state),
    ),
  },
];
