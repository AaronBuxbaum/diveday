import { describe, expect, it } from "vitest";
import type { TripRequirement } from "@/db/schema";
import { diverTranslator } from "@/i18n/messages";
import { readinessBlockerText } from "@/i18n/readiness-labels";
import { checklistDetailText } from "@/i18n/readiness-summary-labels";
import { DEFAULT_DIVER_LOCALE, DIVER_LOCALES } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { blockerActionLabelText, blockerItemText, blockerRowText } from "@/i18n/today-labels";
import { nowDate } from "@/lib/time/clock";
import { aboardBlockerKind, type ReadinessBlockerParams } from "./readiness";
import {
  READINESS_BLOCKERS,
  type ReadinessBlockerCode,
  type ReadinessBlockerRow,
} from "./readiness-blocker-codes";
import { buildDiverChecklist } from "./readiness-summary";
import { turnAwayReasons } from "./turn-away";

const MATRIX: Record<ReadinessBlockerCode, ReadinessBlockerRow> = {
  requirements_not_configured: {
    category: "setup",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: null,
    sentenceKey: "shared.readiness.blockers.requirementsNotConfigured",
    fixKey: "today.blockerAction.setRequirements",
    rowKey: "today.blockerRow.requirementsNotConfigured",
    itemKey: "today.diverItem.requirements",
    checklistKey: "ready.checklistDetail.setupGeneric",
  },
  identity_unconfirmed: {
    category: "setup",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: "identity",
    sentenceKey: "shared.readiness.blockers.identityUnconfirmed",
    fixKey: "today.blockerAction.confirmIdentity",
    rowKey: "today.blockerRow.identityUnconfirmed",
    itemKey: "today.diverItem.identity",
    checklistKey: "ready.checklistDetail.identityUnconfirmed",
  },
  waiver_not_sent: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.waiverNotSent",
    fixKey: "today.blockerAction.sendWaiver",
    rowKey: "today.blockerRow.waiverNotSent",
    itemKey: "today.diverItem.waiver",
    checklistKey: "ready.checklistDetail.waiverNotSent",
  },
  waiver_lapsed: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.waiverLapsed",
    fixKey: "today.blockerAction.sendWaiver",
    rowKey: "today.blockerRow.waiverLapsed",
    itemKey: "today.diverItem.waiver",
    checklistKey: "ready.checklistDetail.waiverLapsed",
  },
  waiver_runs_out: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.waiverRunsOut",
    fixKey: "today.blockerAction.sendWaiver",
    rowKey: "today.blockerRow.waiverRunsOut",
    itemKey: "today.diverItem.waiver",
    checklistKey: "ready.checklistDetail.waiverRunsOut",
  },
  waiver_pending: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.waiverPending",
    fixKey: "today.blockerAction.nudgeWaiver",
    rowKey: "today.blockerRow.waiverPending",
    itemKey: "today.diverItem.waiver",
    checklistKey: "ready.checklistDetail.waiverPending",
  },
  medical_review: {
    category: "waiver",
    aboard: "medical",
    checklistState: "waiting",
    turnAway: "medical",
    sentenceKey: "shared.readiness.blockers.medicalReview",
    fixKey: "today.blockerAction.reviewMedical",
    rowKey: "today.blockerRow.medicalReview",
    itemKey: "today.diverItem.medicalReview",
    checklistKey: "ready.checklistDetail.medicalReview",
  },
  medical_not_cleared: {
    category: "waiver",
    aboard: "medical",
    checklistState: "waiting",
    turnAway: "medical",
    sentenceKey: "shared.readiness.blockers.medicalNotCleared",
    fixKey: "today.blockerAction.contactDiver",
    rowKey: "today.blockerRow.medicalNotCleared",
    itemKey: "today.diverItem.medicalNotCleared",
    checklistKey: "ready.checklistDetail.medicalReview",
  },
  waiver_seal_failed: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.waiverSealFailed",
    fixKey: "today.blockerAction.checkWaiver",
    rowKey: "today.blockerRow.waiverSealFailed",
    itemKey: "today.diverItem.waiver",
    checklistKey: "ready.checklistDetail.waiverSealCheck",
  },
  guardian_signature_missing: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.guardianSignatureMissing",
    fixKey: "today.blockerAction.reissueWaiver",
    rowKey: "today.blockerRow.guardianSignatureMissing",
    itemKey: "today.diverItem.guardianSignature",
    checklistKey: "ready.checklistDetail.guardianSignatureMissing",
  },
  course_form_unsigned: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.courseFormUnsigned",
    fixKey: "today.blockerAction.getCourseFormsSigned",
    rowKey: "today.blockerRow.courseFormUnsigned",
    itemKey: "today.diverItem.courseForm",
    checklistKey: "ready.checklistDetail.courseFormUnsigned",
  },
  course_form_guardian_missing: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.courseFormGuardianMissing",
    fixKey: "today.blockerAction.getCourseFormsSigned",
    rowKey: "today.blockerRow.courseFormUnsigned",
    itemKey: "today.diverItem.courseForm",
    checklistKey: "ready.checklistDetail.courseFormGuardianMissing",
  },
  training_mark_invalid: {
    category: "setup",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: null,
    sentenceKey: "shared.readiness.blockers.trainingMarkInvalid",
    fixKey: "today.blockerAction.clearTrainingMark",
    rowKey: "today.blockerRow.trainingMarkInvalid",
    itemKey: "today.diverItem.trainingMark",
    checklistKey: "ready.checklistDetail.trainingMarkInvalid",
  },
  certification_missing: {
    category: "certification",
    aboard: "certification",
    checklistState: "action",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationMissing",
    fixKey: "today.blockerAction.addCard",
    rowKey: "today.blockerRow.certificationMissing",
    itemKey: "today.diverItem.certificationMissing",
    checklistKey: "ready.checklistDetail.certificationMissing",
  },
  certification_pending: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationPending",
    fixKey: "today.blockerAction.verifyCard",
    rowKey: "today.blockerRow.certificationPending",
    itemKey: "today.diverItem.certificationUnverified",
    checklistKey: "ready.checklistDetail.certificationPending",
  },
  certification_self_declared: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationSelfDeclared",
    fixKey: "today.blockerAction.askForCard",
    rowKey: "today.blockerRow.certificationSelfDeclared",
    itemKey: "today.diverItem.certificationUnverified",
    checklistKey: "ready.checklistDetail.certificationSelfDeclared",
  },
  certification_insufficient: {
    category: "certification",
    aboard: "certification",
    checklistState: "action",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationInsufficient",
    fixKey: "today.blockerAction.reviewCard",
    rowKey: "today.blockerRow.certificationInsufficient",
    itemKey: "today.diverItem.certificationInsufficient",
    checklistKey: "ready.checklistDetail.certificationInsufficient",
  },
  certification_in_training: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationInTraining",
    fixKey: "today.blockerAction.checkCourseResult",
    rowKey: "today.blockerRow.certificationInTraining",
    itemKey: "today.diverItem.certificationInTraining",
    checklistKey: "ready.checklistDetail.certificationInTraining",
  },
  certification_not_yet: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.certificationNotYet",
    fixKey: "today.blockerAction.contactDiver",
    rowKey: "today.blockerRow.certificationNotYet",
    itemKey: "today.diverItem.certificationNotYet",
    checklistKey: "ready.checklistDetail.certificationNotYet",
  },
  specialty_missing: {
    category: "certification",
    aboard: "certification",
    checklistState: "action",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.specialtyMissing",
    fixKey: "today.blockerAction.addSpecialty",
    rowKey: "today.blockerRow.specialtyMissing",
    itemKey: "today.diverItem.specialty",
    checklistKey: "ready.checklistDetail.specialtyMissing",
  },
  specialty_pending: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.specialtyPending",
    fixKey: "today.blockerAction.verifySpecialty",
    rowKey: "today.blockerRow.specialtyPending",
    itemKey: "today.diverItem.specialty",
    checklistKey: "ready.checklistDetail.specialtyPending",
  },
  specialty_import_unconfirmed: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.specialtyImportUnconfirmed",
    fixKey: "today.blockerAction.confirmSpecialty",
    rowKey: "today.blockerRow.specialtyImportUnconfirmed",
    itemKey: "today.diverItem.specialty",
    checklistKey: "ready.checklistDetail.specialtyImportUnconfirmed",
  },
  nitrox_missing: {
    category: "certification",
    aboard: "certification",
    checklistState: "action",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.nitroxMissing",
    fixKey: "today.blockerAction.addNitroxCard",
    rowKey: "today.blockerRow.nitroxMissing",
    itemKey: "today.diverItem.nitrox",
    checklistKey: "ready.checklistDetail.nitroxMissing",
  },
  nitrox_pending: {
    category: "certification",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.nitroxPending",
    fixKey: "today.blockerAction.verifyNitroxCard",
    rowKey: "today.blockerRow.nitroxPending",
    itemKey: "today.diverItem.nitrox",
    checklistKey: "ready.checklistDetail.nitroxPending",
  },
  nitrox_self_declared: {
    category: "certification",
    aboard: "certification",
    checklistState: "action",
    turnAway: "card",
    sentenceKey: "shared.readiness.blockers.nitroxSelfDeclared",
    fixKey: "today.blockerAction.askForNitroxCard",
    rowKey: "today.blockerRow.nitroxSelfDeclared",
    itemKey: "today.diverItem.nitrox",
    checklistKey: "ready.checklistDetail.nitroxSelfDeclared",
  },
  under_minimum_age: {
    category: "setup",
    aboard: "certification",
    checklistState: "waiting",
    turnAway: "age",
    sentenceKey: "shared.readiness.blockers.underMinimumAge",
    fixKey: "today.blockerAction.checkDateOfBirth",
    rowKey: "today.blockerRow.underMinimumAge",
    itemKey: "today.diverItem.underMinimumAge",
    checklistKey: "ready.checklistDetail.underMinimumAge",
  },
  payment_due: {
    category: "payment",
    aboard: "payment",
    checklistState: "action",
    turnAway: "payment",
    sentenceKey: "shared.readiness.blockers.paymentDue",
    fixKey: "today.blockerAction.takePayment",
    rowKey: "today.blockerRow.paymentDue",
    itemKey: "today.diverItem.payment",
    checklistKey: "ready.checklistDetail.paymentDue",
  },
  payment_refunded: {
    category: "payment",
    aboard: "payment",
    checklistState: "action",
    turnAway: "payment",
    sentenceKey: "shared.readiness.blockers.paymentRefunded",
    fixKey: "today.blockerAction.takePayment",
    rowKey: "today.blockerRow.paymentRefunded",
    itemKey: "today.diverItem.payment",
    checklistKey: "ready.checklistDetail.paymentDue",
  },
  readiness_unavailable: {
    category: "setup",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: null,
    sentenceKey: "shared.readiness.blockers.readinessUnavailable",
    fixKey: "today.blockerAction.checkReadiness",
    rowKey: "today.blockerRow.readinessUnavailable",
    itemKey: "today.diverItem.readiness",
    checklistKey: "ready.checklistDetail.readinessUnavailable",
  },
};

const CODES = Object.keys(MATRIX) as ReadinessBlockerCode[];

const PARAMS: Partial<Record<ReadinessBlockerCode, ReadinessBlockerParams>> = {
  course_form_unsigned: { formTitle: "Dive form" },
  course_form_guardian_missing: { formTitle: "Dive form" },
  certification_insufficient: { requiredLevel: "advanced_open_water" },
  certification_in_training: { requiredLevel: "advanced_open_water" },
  certification_not_yet: { requiredLevel: "advanced_open_water" },
  specialty_missing: { specialty: "wreck" },
  specialty_pending: { specialty: "wreck" },
  specialty_import_unconfirmed: { specialty: "wreck" },
  under_minimum_age: { age: 14, minimumAge: 15 },
};

function blocker(code: ReadinessBlockerCode) {
  return { code, params: PARAMS[code] };
}

function staffValues(locale: string) {
  const t = staffTranslator(locale);
  return {
    count: 1,
    form: "Dive form",
    level: t("shared.readiness.certificationLevels.advancedOpenWater"),
    specialty: t("shared.readiness.specialties.wreck"),
    age: 14,
    minimumAge: 15,
  };
}

const REQUIREMENT: TripRequirement = {
  shopId: "shop",
  tripId: "trip",
  requiresWaiver: true,
  minimumCertificationLevel: "open_water",
  minimumCertificationIsDefault: false,
  requiredSpecialties: [],
  requiresNitrox: false,
  requiresPayment: true,
  createdAt: nowDate(),
  updatedAt: nowDate(),
};

function checklistState(code: ReadinessBlockerCode) {
  const items = buildDiverChecklist(
    REQUIREMENT,
    { status: "blocked", blockers: [blocker(code)] },
    { participantType: "diver" },
  );
  const item = items.find((candidate) => candidate.state !== "done");
  return item?.state;
}

describe("what every readiness blocker means, everywhere it is read", () => {
  it("has a row for every code and a code for every row", () => {
    expect(Object.keys(READINESS_BLOCKERS).sort()).toEqual([...CODES].sort());
  });

  it("holds exactly the matrix, cell for cell", () => {
    expect(READINESS_BLOCKERS).toEqual(MATRIX);
  });

  it.each(CODES)("%s asks the crew aboard for its kind", (code) => {
    expect(aboardBlockerKind([blocker(code)])).toBe(MATRIX[code].aboard);
  });

  it.each(CODES)("%s is the diver's to do or the shop's", (code) => {
    expect(checklistState(code)).toBe(MATRIX[code].checklistState);
  });

  it.each(CODES)("%s allows its turn-away reason", (code) => {
    const reason = MATRIX[code].turnAway;
    expect(turnAwayReasons({ status: "blocked", blockers: [blocker(code)] })).toEqual(
      reason === null ? [] : [reason],
    );
  });

  it.each(DIVER_LOCALES)("words every code with its own keys in %s", (locale) => {
    const staff = staffTranslator(locale);
    const diver = diverTranslator(locale);
    const values = staffValues(locale);
    for (const code of CODES) {
      const row = MATRIX[code];
      expect(readinessBlockerText(staff, blocker(code)), code).toBe(staff(row.sentenceKey, values));
      expect(blockerActionLabelText(staff, code), code).toBe(staff(row.fixKey, values));
      expect(blockerRowText(staff, blocker(code)), code).toBe(staff(row.rowKey, values));
      expect(blockerItemText(staff, blocker(code)), code).toBe(staff(row.itemKey, values));
      expect(
        checklistDetailText(diver, {
          category: row.category,
          state: row.checklistState,
          detailCode: code,
          actionable: [],
        }),
        code,
      ).toBe(diver(row.checklistKey));
    }
  });

  function renderings(locale: string, code: ReadinessBlockerCode) {
    const staff = staffTranslator(locale);
    const row = MATRIX[code];
    return [
      readinessBlockerText(staff, blocker(code)),
      blockerActionLabelText(staff, code),
      blockerRowText(staff, blocker(code)),
      blockerItemText(staff, blocker(code)),
      checklistDetailText(diverTranslator(locale), {
        category: row.category,
        state: row.checklistState,
        detailCode: code,
        actionable: [],
      }),
    ];
  }

  it.each(DIVER_LOCALES)("renders every code as finished words in %s", (locale) => {
    for (const code of CODES) {
      for (const words of renderings(locale, code)) {
        expect(words.trim(), code).not.toBe("");
        expect(words, code).not.toMatch(/^[A-Za-z]\w*(\.\w+)+$/);
        expect(words, code).not.toMatch(/[{}]/);
        expect(words, code).not.toBe(code);
      }
    }
  });

  it.each(DIVER_LOCALES.filter((locale) => locale !== DEFAULT_DIVER_LOCALE))(
    "speaks %s rather than falling back to the English",
    (locale) => {
      for (const code of CODES) {
        const english = renderings(DEFAULT_DIVER_LOCALE, code);
        renderings(locale, code).forEach((words, index) => {
          expect(words, code).not.toBe(english[index]);
        });
      }
    },
  );
});
