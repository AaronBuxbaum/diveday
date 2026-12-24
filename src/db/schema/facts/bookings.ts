import type * as tables from "../bookings";
import type { TableFactsOf } from "./table-facts";

export const bookingsFacts = {
  bookings: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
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
  },
} satisfies TableFactsOf<typeof tables>;
