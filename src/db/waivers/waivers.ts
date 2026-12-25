/**
 * Waivers — the public surface.
 *
 * This file is the whole importable contract: everything outside these files
 * reaches for `./waivers` (or `@/db/waivers/waivers`), never a `waivers-*` sibling. The
 * implementation is split along the groups a reader navigates by:
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `./waivers-templates.ts` | the release text: current template, history, saving a version, exposure of a change |
 * | `./waivers-audit.ts` | reading signed records back: integrity audit, staff and diver copies |
 * | `./waivers-requests.ts` | issuing a signing link, and whether one is live |
 * | `./waivers-completion.ts` | the bearer's side: token, draft, guardian, emergency contact, completion |
 * | `./waivers-delivery-status.ts` | how a request reached the diver, per channel |
 * | `./waivers-in-person.ts` | a release signed at the counter |
 * | `./waivers-medical.ts`, `./waivers-medical-holds.ts`, `./waivers-medical-types.ts` | a physician's evaluation, the medical hold, retiring a refusal |
 * | `./waivers-trip-status.ts` | each booking's waiver status on a departure |
 *
 * Adding a function to a sibling does not publish it — name it here too. The
 * siblings import each other by file, so this barrel is never in a cycle.
 */

export {
  type CounterWaiverKey,
  claimCounterLink,
  closedCounterCode,
  doorNeedsDeskGuardian,
  getWaiverForToken,
  type LinkWaiverKey,
  refuseLinkSignedElsewhere,
  refuseSignedElsewhere,
  signedElsewhereShop,
  staleWaiverRecordForToken,
  type ThreadWaiverKey,
  type TokenWaiverState,
  threadWaiverAwaitsPhysician,
  threadWaiverKey,
  type WaiverKey,
  type WaiverLinkDoor,
  waiverLinkDoor,
} from "./waiver-doors";
export {
  type EmergencyContactInput,
  getEmergencyContactForBearer,
  getEmergencyContactForPerson,
  recordBookingEmergencyContact,
  recordPersonEmergencyContact,
} from "./waiver-emergency-contacts";
/** Who may manage the release: the waiver pages' gate (`requireShopSurface`'s `allow`). */
export {
  getSignedWaiverForDiver,
  getSignedWaiverRecordForShop,
  listSignedWaiversByPerson,
  listWaiverIntegrityAudit,
  SIGNED_RECORD_VIEWS,
  type SignedRecordView,
  type SignedWaiverEntry,
  type SignedWaiverForDiver,
  signedRecordViewParam,
  WAIVER_INTEGRITY_PAGE_SIZE,
  type WaiverIntegrityAuditPage,
} from "./waivers-audit";
export {
  type CompleteWaiverOutcome,
  completeWaiver,
  type GuardianInput,
  recordWaiverDraft,
} from "./waivers-completion";
export {
  type DiverWaiverRequestStatus,
  getDiverWaiverChannelStates,
  getDiverWaiverRequestStatus,
  recordWaiverDelivery,
  type WaiverChannelDeliveryState,
  type WaiverChannelDeliveryStates,
} from "./waivers-delivery-status";
export {
  type InPersonWaiverOutcome,
  type InPersonWaiverSubject,
  recordInPersonWaiver,
} from "./waivers-in-person";
export {
  attachDiverMedicalForm,
  contactOnFile,
  diverMedicalFormOpen,
  doctorPageOpen,
  earlierReferralForOpenHold,
  getDiverMedicalForm,
  getDiverMedicalFormForHold,
  getDoctorReferral,
  getMedicalClearanceDocument,
  recordMedicalEvaluation,
  rejectDiverMedicalForm,
  retireMedicalRefusal,
  revealDoctorReferral,
} from "./waivers-medical";
export { hasUnansweredMedicalHold } from "./waivers-medical-holds";
export type {
  DoctorReferral,
  DoctorReferralAnswers,
  MedicalEvaluationOutcome,
  MedicalEvaluationResult,
  ReadContact,
  RejectDiverMedicalFormResult,
  RetireMedicalRefusalResult,
} from "./waivers-medical-types";
export {
  hasLivePersonWaiverRequest,
  type IssueWaiverOutcome,
  type IssueWaiverRefusal,
  issueWaiverRequest,
  type OpenThreadWaiverOutcome,
  openWaiverInThread,
  refusalHoldsSend,
} from "./waivers-requests";
export {
  getCurrentWaiverGeneration,
  getCurrentWaiverTemplate,
  getSignedRecordShopAnswers,
  getWaiverTemplateQuestions,
  recordWaiverTemplate,
  type SaveWaiverTemplateInput,
  type SaveWaiverTemplateResult,
  type StandingWaiverExposure,
  standingWaiverExposure,
  type WaiverDeliveryChannel,
} from "./waivers-templates";
export { listTripsWaiverStatuses, listTripWaiverStatuses } from "./waivers-trip-status";
