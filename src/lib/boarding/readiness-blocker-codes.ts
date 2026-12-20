import type { DiverMessageKey } from "@/i18n/messages";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { TodayActionKind } from "@/lib/day/today-kinds";
import type { TurnAwayReason } from "./turn-away";

export type ReadinessBlockerCode =
  | "requirements_not_configured"
  | "identity_unconfirmed"
  | "waiver_not_sent"
  /** A signed release lapsed (year, evaluation, or terms changed) with no fresh link out; the diver signs again. */
  | "waiver_lapsed"
  /** Valid today but runs out before the trip ends (`waiverClockInstant`); blocks like `waiver_lapsed`. */
  | "waiver_runs_out"
  | "waiver_pending"
  | "medical_review"
  | "medical_not_cleared"
  /** The nightly seal check failed: a changed medical answer still looks signed. Staff investigate; nobody aboard clears it. */
  | "waiver_seal_failed"
  /** A minor signed alone; a parent or guardian has not (ADR 20260907-guardian-co-signature). */
  | "guardian_signature_missing"
  /** One per unsigned course form (ADR 20261008-course-forms), while the switch blocks, and always for medical screening. */
  | "course_form_unsigned"
  /** Signed as a minor with no guardian beside them; the fix is the guardian's signature. */
  | "course_form_guardian_missing"
  /** A training mark that no longer stands; raised until staff clear it, never read as "no mark". */
  | "training_mark_invalid"
  | "certification_missing"
  | "certification_pending"
  | "certification_self_declared"
  | "certification_insufficient"
  /** Booked on a course that certifies the level first; boards on the issued card, never the enrollment. */
  | "certification_in_training"
  /** The diver said they hold no card yet: a blocker, not a refusal (`decideTripAdmission` stays open). */
  | "certification_not_yet"
  | "specialty_missing"
  | "specialty_pending"
  | "specialty_import_unconfirmed"
  | "nitrox_missing"
  | "nitrox_pending"
  | "nitrox_self_declared"
  | "under_minimum_age"
  | "payment_due"
  | "payment_refunded"
  | "readiness_unavailable";

/** The requirement family a blocker belongs to, shared by every readiness view. */
export type BlockerCategory = "waiver" | "certification" | "payment" | "setup";

/** What a blocker aboard asks of the crew. Why: `docs/engineering/code-notes/lib-boarding-readiness.md`, "AboardBlockerKind". */
export type AboardBlockerKind = "medical" | "unknown" | "certification" | "payment";

export type ReadinessBlockerRow = {
  category: BlockerCategory;
  aboard: AboardBlockerKind;
  checklistState: "action" | "waiting";
  turnAway: TurnAwayReason | null;
  sentenceKey: StaffMessageKey;
  fixKey: StaffMessageKey;
  rowKey: StaffMessageKey;
  itemKey: StaffMessageKey;
  checklistKey: DiverMessageKey;
  todayKind: TodayActionKind;
  fixTarget: "trip" | "diver";
  batchKey: StaffMessageKey | null;
};

export const READINESS_BLOCKERS = {
  requirements_not_configured: {
    category: "setup",
    aboard: "unknown",
    checklistState: "waiting",
    turnAway: null,
    sentenceKey: "shared.readiness.blockers.requirementsNotConfigured",
    fixKey: "today.blockerAction.setRequirements",
    rowKey: "today.blockerRow.requirementsNotConfigured",
    itemKey: "today.diverItem.requirements",
    checklistKey: "ready.checklistDetail.setup_generic",
    todayKind: "requirements",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "identity",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: "today.blockerGroup.sendWaivers",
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: "today.blockerGroup.sendWaivers",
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: "today.blockerGroup.sendWaivers",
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: "today.blockerGroup.nudgeWaivers",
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
    todayKind: "medical_review",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "medical_not_cleared",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "waiver",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: "today.blockerGroup.reissueWaivers",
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: null,
  },
  course_form_guardian_missing: {
    category: "waiver",
    aboard: "unknown",
    checklistState: "action",
    turnAway: "waiver",
    sentenceKey: "shared.readiness.blockers.courseFormGuardianMissing",
    fixKey: "today.blockerAction.getCourseFormsSigned",
    rowKey: "today.blockerRow.courseFormGuardianMissing",
    itemKey: "today.diverItem.courseForm",
    checklistKey: "ready.checklistDetail.courseFormGuardianMissing",
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "waiver",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "certification",
    fixTarget: "diver",
    batchKey: null,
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
    todayKind: "payment",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "payment",
    fixTarget: "trip",
    batchKey: null,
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
    todayKind: "readiness_unavailable",
    fixTarget: "trip",
    batchKey: null,
  },
} as const satisfies Record<ReadinessBlockerCode, ReadinessBlockerRow>;

export function isReadinessBlockerCode(code: string): code is ReadinessBlockerCode {
  return Object.hasOwn(READINESS_BLOCKERS, code);
}

export type WaiverBatchCode = {
  [Code in ReadinessBlockerCode]: (typeof READINESS_BLOCKERS)[Code]["batchKey"] extends null
    ? never
    : Code;
}[ReadinessBlockerCode];
