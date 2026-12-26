import type * as tables from "../bookings";
import type { TableFactsOf } from "./table-facts";

export const bookingsFacts = {
  bookings: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    exportWithout: {
      offlineAssignmentGeneration:
        "this database's own authority over offline marks, meaningless in a restored one",
      pendingCheckoutIntentId: "an in-flight Stripe attempt, meaningless elsewhere",
      arrivalTrailAfterSeq: "a cursor into this database's arrival trail",
      rebookedAt:
        "when this canceled seat was last booked again, which tells an old failed refund from the new booking's money",
      seatReopenedAt:
        "when this seat last began a new life, which refuses taps from this installation's older offline copies",
      identityUnconfirmedAt: "review state, not a shop record (H-20260724-one-person-per-email)",
      recapLinkEpoch: "revokes this installation's recap links",
      identityBookedAs:
        "review state: the name the held booking was made under (H-20260724-one-person-per-email)",
      rescheduleMissedFrom: "a notice owed to a held seat, cleared once sent",
      rescheduleMissedPlace: "a notice owed to a held seat, cleared once sent",
      flySafeRecipientUnknown:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: an unresolved local exposure",
      flySafeRecipientSealed:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: an encrypted outbox recipient, cleared at erasure",
      flySafeHoursTold:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: what one email said, kept only to correct it",
      flySafeAcknowledgementFingerprint:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: a state token",
      flySafeCorrectedAt:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: when the correction was accepted or queued",
      flySafeCorrectionId:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: a delivery generation",
      flySafeCorrectionAttempts:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: a retry count",
      flySafeCorrectionLeaseId:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: a worker's claim",
      flySafeCorrectionLeaseUntil:
        "this installation's fly-safe correction state, which cannot be replayed elsewhere: a worker's claim",
      deliveryEmail: "a shared inbox's mail address",
      heldEmergencyContactName: "a held seat's emergency contact, moved to the person at a split",
      heldEmergencyContactPhone: "a held seat's emergency contact, moved to the person at a split",
      paidRentalKinds: "held-seat prep state; the order lines carry what was paid for",
      contactTypedByLeadAt: "seat-claim state (ADR 20260804-seat-claim-links)",
    },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubBookingRows",
        export: "own",
      },
      flySafeAcknowledgedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer resolved the flying-guidance follow-up",
        erase: "null",
        eraseIn: "scrubBookingRows",
      },
      courseNextStepByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which instructor wrote the student their next step",
      },
      courseMaterialsDoneByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer marked the materials done",
      },
      courseFollowupByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which instructor took responsibility for this session’s preparation follow-up",
        export: "withheld",
      },
      referredInByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer marked the seat as a referral student",
      },
      referralFormByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer collected the referral form",
      },
      referralRecordByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer collected the eLearning record",
      },
      trainingPlanByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "planning records involving a merged person are cleared",
        erase: "null",
        eraseIn: "scrubTrainingPlans",
      },
      trainingPlanInstructorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "planning records involving a merged person are cleared",
        erase: "null",
        eraseIn: "scrubTrainingPlans",
      },
      trainingMarkedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer marked the dive as training",
      },
      trainingClearedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer cleared a training mark with forms owed",
      },
    },
  },
  bookingCapabilities: {
    retention: "window",
    export: { excluded: "a bearer credential, never exported" },
    erasure: "swept",
  },
} satisfies TableFactsOf<typeof tables>;
