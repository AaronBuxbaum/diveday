import type { RosterEntry } from "@/app/shop/[shopSlug]/trips/[id]/_components/types";
import type { Booking, Person } from "@/db/schema";
import { aPerson } from "@/test/diver-profile";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function aBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "booking-1",
    shopId: "shop-1",
    tripId: "trip-1",
    personId: "person-1",
    offlineAssignmentGeneration: 0,
    wantsNitrox: false,
    paidRentalKinds: [],
    participantType: "diver",
    bookedAs: "diver",
    conditionsBriefedAt: null,
    carriedFactsConfirmedAt: null,
    lastDivedBand: null,
    diveIntent: null,
    reEntryAsk: null,
    hotelPickupLocation: null,
    dietaryNote: null,
    pickupTime: null,
    status: "booked",
    arrivalTrailAfterSeq: null,
    seatReopenedAt: null,
    rebookedAt: null,
    turnedAwayReason: null,
    turnedAwayAt: null,
    runningLateAt: null,
    cancellationRefundOwedAt: null,
    cancellationRefundOwedReason: null,
    cancellationRefundOwedBy: null,
    pendingCheckoutIntentId: null,
    identityUnconfirmedAt: null,
    recapLinkEpoch: 0,
    identityBookedAs: null,
    deliveryEmail: null,
    heldEmergencyContactName: null,
    heldEmergencyContactPhone: null,
    rescheduleMissedFrom: null,
    rescheduleMissedPlace: false,
    flySafeHoursTold: null,
    flySafeRecipientSealed: null,
    flySafeRecipientUnknown: false,
    flySafeAcknowledgementFingerprint: null,
    flySafeAcknowledgedAt: null,
    flySafeAcknowledgedByPersonId: null,
    flySafeCorrectedAt: null,
    flySafeCorrectionId: null,
    flySafeCorrectionAttempts: 0,
    flySafeCorrectionLeaseId: null,
    flySafeCorrectionLeaseUntil: null,
    minorDeclaredAt: null,
    declaredAge: null,
    partyLeadBookingId: null,
    groupHoldUntil: null,
    groupHoldExpiredAt: null,
    claimedAt: null,
    contactTypedByLeadAt: null,
    referralSource: null,
    welcomeSharedAt: null,
    welcomeHello: null,
    courseNextStep: null,
    courseNextStepAt: null,
    courseNextStepByPersonId: null,
    courseFollowupByPersonId: null,
    courseFollowupAt: null,
    courseFollowupRevision: 0,
    courseMaterialsDoneAt: null,
    courseMaterialsDoneByPersonId: null,
    referredInAt: null,
    referredInByPersonId: null,
    referralFormAt: null,
    referralFormByPersonId: null,
    referralRecordAt: null,
    referralRecordByPersonId: null,
    trainingEnrollmentBookingId: null,
    trainingMarkedAt: null,
    trainingMarkedByPersonId: null,
    trainingPlanInstructorPersonId: null,
    trainingPlanByPersonId: null,
    trainingPlanAt: null,
    trainingClearedAt: null,
    trainingClearedByPersonId: null,
    trainingClearedReason: null,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export type RosterEntryOverrides = {
  booking?: Partial<Booking>;
  person?: Partial<Person>;
  checkedIn?: boolean;
};

export function aRosterEntry(overrides: RosterEntryOverrides = {}): RosterEntry {
  return {
    booking: aBooking(overrides.booking),
    person: aPerson(overrides.person),
    checkedIn: overrides.checkedIn ?? false,
  };
}
