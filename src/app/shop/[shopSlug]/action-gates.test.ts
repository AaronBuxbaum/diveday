import { expect, it } from "vitest";
import {
  type ActionGate,
  type Declaration,
  declarationOf,
} from "@/features/platform/server-action";
import { fileScopedShopContext } from "@/test/db";

fileScopedShopContext();

const FILES = import.meta.glob<Record<string, unknown>>([
  "./{trips,orders}/**/actions.ts",
  "./{trips,orders}/**/*-{actions,action}.ts",
]);

const RULES: Record<string, readonly string[]> = {
  "certifyStudent, else not-authorized": ["certifyDiverFromRosterAction"],
  "configureTrips, else not-authorized": [
    "applySeriesDetailsAction",
    "clearTrainingDiveAction",
    "correctDiveSafetyRecord",
    "markTrainingDiveAction",
    "reinstateTripAction",
    "saveDetailsSection",
    "saveParticipantTermsAction",
    "saveRequirementsAction",
    "saveTrainingPlanAction",
    "setSeriesRepeatAction",
    "updateSeriesCadenceAction",
  ],
  "configureTrips, else not-authorized; weighs refund, else not-authorized": [
    "cancelOffCadenceSeriesAction",
    "cancelSeriesAction",
  ],
  "manageOrders, else not-authorized": ["createOrderAction"],
  "refund, else not-authorized-refund": [
    "keepCancelledSeatMoneyAction",
    "markOwedCancellationReturnedAction",
    "markPaymentHoldHandledAction",
    "matchStripeRefundAction",
    "refundFailedRefundAgainAction",
    "refundOwedCancellationAction",
    "refundPaidAfterCloseAction",
  ],
  staff: [
    "addBuddyTeamMemberAction",
    "addDockRiderAction",
    "addIncidentAddendumAction",
    "addIncidentPersonAction",
    "addInternalNoteAction",
    "addKnownDiverToWaitlistAction",
    "addManifestPrivateNoteAction",
    "addToWaitlistAction",
    "answerSnagAction",
    "assignGearUnit",
    "cancelTripAction",
    "carryWaitlistAction",
    "checkInAction",
    "checkOutTripGearSetAction",
    "claimCourseFollowupAction",
    "clearConditionsAction",
    "confirmDiverIdentityAction",
    "confirmProposedGearUnits",
    "createClassroomActivityAction",
    "createDirectTripInvitationAction",
    "crewRollCallAction",
    "deleteInternalNoteAction",
    "deleteSightingAction",
    "discardIncidentDraftAction",
    "dismissDockObservationAction",
    "dissolveBuddyTeamAction",
    "elearningCheckAction",
    "emergencyShowSeatMedicalAlertAction",
    "fileIncidentReportAction",
    "formBuddyTeamAction",
    "holdCounterPaymentAction",
    "holdDepartureNoteAction",
    "invitePastDiverAction",
    "issueCourseFormQrAction",
    "issuePartyWaiverQrAction",
    "linkSquareReceiptAction",
    "markCardProcessedAction",
    "markMissingDiverFoundAction",
    "markMissingSubjectFoundAction",
    "markNoShowAction",
    "markPartyPaidAction",
    "markRosterWaiverInPersonAction",
    "markTripCaughtUpAction",
    "moveSeatAction",
    "moveTripCrewAction",
    "noteSnagAction",
    "offerAnotherDayAction",
    "pasteListAction",
    "preDepartureCheckAction",
    "previewPartyPaymentAction",
    "raiseMissingDiverAlertAction",
    "recordConservationAction",
    "recordDeckCountAction",
    "recordDiveNotMadeAction",
    "recordDiveParticipationAction",
    "recordLocalReceiptAction",
    "recordPaperCourseFormAction",
    "recordPurchaseAction",
    "recordRecoveryFollowUpAction",
    "recordRoomChargeAction",
    "recordSightingAction",
    "recordTripPrintPdfAction",
    "referralStudentAction",
    "refreshAction",
    "releaseGearUnitAction",
    "releaseSquareReceiptAction",
    "removeBuddyTeamMemberAction",
    "removeIncidentPersonAction",
    "repointDiverIdentityAction",
    "restoreInternalNoteAction",
    "retryDockObservationsAction",
    "returnTripGearSetAction",
    "returnTripGearUnitAction",
    "rollCallAction",
    "saveConditionsAction",
    "saveCourseNextStepAction",
    "saveCourseTeachingNoteAction",
    "saveExecutedDiveAction",
    "saveIncidentDraftAction",
    "saveRosterEmergencyContactAction",
    "searchOrderCustomersAction",
    "setCourseMaterialsDoneAction",
    "setCourseStepDoneAction",
    "setElearningCodeAction",
    "setIncidentLegalHoldAction",
    "setTripStageAction",
    "splitDiverIdentityAction",
    "startMissingDiverReportAction",
    "teamUpPartiesAction",
    "transitionClassroomActivityAction",
    "turnAwayAction",
    "undoCheckInAction",
    "undoDiveNotMadeAction",
    "undoNoShowAction",
    "undoRemoveBookingAction",
    "updateBookingDietaryNoteAction",
    "updateBookingPickupAction",
    "updateTripCrewAction",
    "voidCounterAction",
    "voidLocalOrderAction",
    "withdrawCrewAwayAcknowledgementAction",
  ],
  "staff; asks manageOrders, else void-failed": ["voidAction"],
  "staff; asks overrideCertBlock, else not-authorized": ["setParticipantTypeAction"],
  "staff; asks refund, else not-authorized": [
    "markPaymentAction",
    "recordPurchaseRefundAction",
    "refundAction",
  ],
  "staff; asks refund, else refund-not-authorized": ["releaseBlowoutRefundsAction"],
  "staff; asks retireMedicalRefusal, else not-authorized": ["sendNewWaiverAction"],
  "staff; asks startIncidentGate, else not-authorized": ["startIncidentReportAction"],
  "staff; weighs liveStaffGate, else no notice": ["settledCounterPaymentHrefAction"],
  "staff; weighs medicalAlertGate, else not-authorized": ["showSeatMedicalAlertAction"],
  "staff; weighs refund, else not-authorized": [
    "callBlowoutAction",
    "removeBookingAction",
    "resumeBlowoutAction",
  ],
};

const BOUND = { tripId: "00000000-0000-4000-8000-000000000001" };

function spoken({ allow, refusal }: ActionGate, declaredBy: string): string {
  const who = typeof allow === "function" ? declaredBy : String(allow);
  return `${who}, else ${refusal.notice ?? "no notice"}`;
}

function openedTo(gate: Declaration["gate"]): string {
  const gates = typeof gate === "function" ? gate(BOUND) : gate;
  return gates === "staff" ? gates : gates.map((each) => spoken(each, "")).join(" and ");
}

function ruleOf({ gate, asks, weighs }: Declaration): string {
  return [
    openedTo(gate),
    asks && `asks ${spoken(asks(BOUND), asks.name)}`,
    weighs && `weighs ${spoken(weighs(BOUND), weighs.name)}`,
  ]
    .filter(Boolean)
    .join("; ");
}

it("names who may run every action on a departure and on Orders", async () => {
  const declared: Record<string, string[]> = {};
  for (const load of Object.values(FILES)) {
    for (const [name, action] of Object.entries(await load())) {
      const spec = typeof action === "function" ? declarationOf(action) : undefined;
      if (!spec) continue;
      const rule = ruleOf(spec);
      declared[rule] = [...(declared[rule] ?? []), name].sort();
    }
  }
  expect(declared).toEqual(RULES);
});
