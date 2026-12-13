import { boatWorkText } from "@/features/crew-and-boats/boat-work/labels";
import type { BoatWorkCode } from "@/features/crew-and-boats/boat-work/rules";
import type { RollCallLabel } from "@/lib/boarding/manifests";
import {
  BLOCKER_CATEGORY,
  type ReadinessBlockerCode,
  type ReadinessBlockerParams,
} from "@/lib/boarding/readiness";
import { REMINDER_ACTION_CODES } from "@/lib/boarding/readiness-summary";
import type { CertificationCardRowState } from "@/lib/certifications/certification-cards";
import { GUARDIAN_RELATIONSHIPS } from "@/lib/people/guardian";
import { INCIDENT_KINDS, INCIDENT_SEVERITIES } from "@/lib/safety/incident-reports";
import {
  CARD_STATUS_KEYS,
  CERTIFICATION_ROW_STATE_BADGE,
  HELD_CARD_STATUS_KEYS,
} from "./card-labels";
import {
  DIVER_GUARDIAN_RELATIONSHIP_KEYS,
  guardianRelationshipText,
  staffGuardianRelationshipOptions,
} from "./guardian-labels";
import { INCIDENT_KIND_KEYS, INCIDENT_SEVERITY_KEYS } from "./incident-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { rollCallLabelText } from "./manifest-labels";
import { diverTranslator } from "./messages";
import {
  DIVER_PARTICIPANT_CHOICE_KEYS,
  DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS,
  DIVER_PARTICIPANT_TYPE_KEYS,
  STAFF_JOINED_DIVING_KEYS,
  STAFF_LEFT_DIVING_KEYS,
  STAFF_PARTICIPANT_TYPE_KEYS,
  STAFF_PASSENGER_COUNT_KEYS,
  staffJoinedDivingLabel,
  staffLeftDivingLabel,
  staffParticipantTypeLabel,
} from "./participant-labels";
import {
  CERTIFICATION_LEVEL_KEYS,
  DIVER_CERTIFICATION_AGENCY_KEYS,
  DIVER_CERTIFICATION_LEVEL_KEYS,
  DIVER_DIVE_RECENCY_KEYS,
  DIVER_SPECIALTY_KEYS,
  READINESS_STATUS_KEYS,
  readinessBlockerText,
  readinessStatusText,
  SPECIALTY_KEYS,
  STAFF_DIVE_RECENCY_KEYS,
} from "./readiness-labels";
import { CHECKLIST_DETAIL_KEYS } from "./readiness-summary-labels";
import { reminderActionText } from "./reminder-labels";
import { staffTranslator } from "./staff-messages";
import { type WaiverRowState, waiverRowStateText } from "./waiver-labels";

function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

const BOAT_WORK_CODES = everyCodeOf<BoatWorkCode>({
  missing_sizes: true,
  ungated_nitrox: true,
  missing_contact: true,
  open_orders: true,
});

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

/**
 * The params the readiness engine attaches to the five blockers whose sentence
 * interpolates. A code that grows a placeholder and no params throws here
 * rather than printing a brace on a roster row — which is assertion 1 above,
 * and the reason this table plumbs the real resolver instead of the map.
 */
const BLOCKER_PARAMS: Partial<Record<ReadinessBlockerCode, ReadinessBlockerParams>> = {
  certification_insufficient: { requiredLevel: "advanced_open_water" },
  certification_in_training: { requiredLevel: "advanced_open_water" },
  certification_not_yet: { requiredLevel: "advanced_open_water" },
  specialty_missing: { specialty: "wreck" },
  specialty_pending: { specialty: "wreck" },
  specialty_import_unconfirmed: { specialty: "wreck" },
  under_minimum_age: { age: 14, minimumAge: 15 },
};

export const BOARDING_LABEL_MAP_CASES: readonly LabelMapCase[] = [
  {
    module: "../features/crew-and-boats/boat-work/labels.ts",
    map: "BOAT_WORK_KEYS",
    rows: codeRows(BOAT_WORK_CODES, (locale, code) =>
      boatWorkText(staffTranslator(locale), { code, count: 2, tone: "work" }),
    ),
  },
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
    map: "GUARDIAN_RELATIONSHIP_KEYS",
    rows: codeRows(GUARDIAN_RELATIONSHIPS, (locale, relationship) =>
      guardianRelationshipText(staffTranslator(locale), relationship),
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
    module: "guardian-labels.ts",
    map: "GUARDIAN_RELATIONSHIP_OPTION_KEYS",
    // The `<select>`'s own spelling of the same two codes, private to the
    // module and reachable only through the options builder.
    rows: codeRows(GUARDIAN_RELATIONSHIPS, (locale, relationship) => {
      const options = staffGuardianRelationshipOptions(staffTranslator(locale));
      return options.find((option) => option.value === relationship)?.label ?? null;
    }),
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
    map: "STAFF_PARTICIPANT_TYPE_KEYS",
    rows: codeRows(keysOf(STAFF_PARTICIPANT_TYPE_KEYS), (locale, type) =>
      staffParticipantTypeLabel(staffTranslator(locale), type),
    ),
  },
  {
    module: "staff-participant-labels.ts",
    map: "STAFF_LEFT_DIVING_KEYS",
    rows: codeRows(keysOf(STAFF_LEFT_DIVING_KEYS), (locale, type) =>
      staffLeftDivingLabel(staffTranslator(locale), type),
    ),
  },
  {
    module: "staff-participant-labels.ts",
    map: "STAFF_JOINED_DIVING_KEYS",
    rows: codeRows(keysOf(STAFF_JOINED_DIVING_KEYS), (locale, type) =>
      staffJoinedDivingLabel(staffTranslator(locale), type),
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
    module: "participant-labels.ts",
    map: "DIVER_PARTICIPANT_TYPE_KEYS",
    rows: codeRows(keysOf(DIVER_PARTICIPANT_TYPE_KEYS), (locale, type) =>
      diverTranslator(locale)(DIVER_PARTICIPANT_TYPE_KEYS[type]),
    ),
  },
  {
    module: "participant-labels.ts",
    map: "DIVER_PARTICIPANT_CHOICE_KEYS",
    rows: codeRows(keysOf(DIVER_PARTICIPANT_CHOICE_KEYS), (locale, type) =>
      diverTranslator(locale)(DIVER_PARTICIPANT_CHOICE_KEYS[type], { price: "$45" }),
    ),
  },
  {
    module: "participant-labels.ts",
    map: "DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS",
    rows: codeRows(keysOf(DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS), (locale, type) =>
      diverTranslator(locale)(DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS[type]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "READINESS_STATUS_KEYS",
    rows: codeRows(keysOf(READINESS_STATUS_KEYS), (locale, status) =>
      readinessStatusText(staffTranslator(locale), status),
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
    map: "DIVER_DIVE_RECENCY_KEYS",
    rows: codeRows(keysOf(DIVER_DIVE_RECENCY_KEYS), (locale, band) =>
      diverTranslator(locale)(DIVER_DIVE_RECENCY_KEYS[band]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "STAFF_DIVE_RECENCY_KEYS",
    rows: codeRows(keysOf(STAFF_DIVE_RECENCY_KEYS), (locale, band) =>
      staffTranslator(locale)(STAFF_DIVE_RECENCY_KEYS[band]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "DIVER_SPECIALTY_KEYS",
    rows: codeRows(keysOf(DIVER_SPECIALTY_KEYS), (locale, specialty) =>
      diverTranslator(locale)(DIVER_SPECIALTY_KEYS[specialty]),
    ),
  },
  {
    module: "readiness-labels.ts",
    map: "READINESS_BLOCKER_KEYS",
    // Private, twenty-two codes, and the one map in the directory whose
    // resolver translates a *second* code into the placeholder it fills.
    rows: codeRows(keysOf(BLOCKER_CATEGORY), (locale, code) =>
      readinessBlockerText(staffTranslator(locale), { code, params: BLOCKER_PARAMS[code] }),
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
    module: "readiness-summary-labels.ts",
    map: "CHECKLIST_DETAIL_KEYS",
    rows: codeRows(keysOf(CHECKLIST_DETAIL_KEYS), (locale, detail) =>
      diverTranslator(locale)(CHECKLIST_DETAIL_KEYS[detail]),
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
