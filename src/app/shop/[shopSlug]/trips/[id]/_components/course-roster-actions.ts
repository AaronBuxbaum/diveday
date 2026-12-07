import {
  certifyDiverFromRosterAction,
  markCardProcessedAction,
  saveCourseNextStepAction,
  setCourseMaterialsDoneAction,
  setCourseStepDoneAction,
} from "../course-actions";
import { elearningCheckAction } from "../elearning-actions";
import { setElearningCodeAction } from "../elearning-code-actions";
import { referralStudentAction } from "../referral-actions";
import { clearTrainingDiveAction, markTrainingDiveAction } from "../training-mark-actions";

/**
 * A course session's three acts of teaching on the Trip page, bound to this
 * departure: certify a student, write their next step, mark their learning
 * materials done. They travel together, because a roster that could certify a
 * student but not tell them what comes next is half a session's record. A fun
 * dive gets none of them, and each writer refuses one anyway.
 *
 * The materials tick is drawn per seat only when the course carries materials
 * (`TripGuests.courseHasMaterials`, ADR 20261008-course-learning-materials).
 */
export function courseRosterActions(isCourseSession: boolean, tripId: string) {
  if (!isCourseSession) return {};
  return {
    certifyDiverAction: certifyDiverFromRosterAction.bind(null, tripId),
    saveCourseNextStepAction: saveCourseNextStepAction.bind(null, tripId),
    markCardProcessedAction: markCardProcessedAction.bind(null, tripId),
    setCourseMaterialsDoneAction: setCourseMaterialsDoneAction.bind(null, tripId),
    setCourseStepDoneAction: setCourseStepDoneAction.bind(null, tripId),
    setElearningCodeAction: setElearningCodeAction.bind(null, tripId),
    elearningCheckAction: elearningCheckAction.bind(null, tripId),
    // A referral student and the papers the desk collects.
    referralStudentAction: referralStudentAction.bind(null, tripId),
  };
}

/**
 * Mark and clear a training dive on a charter seat, bound only
 * where both can be used: a departure that is not itself a course session,
 * for a staffer who may configure trips (owner, manager, instructor). A
 * captain is offered neither (security review U7); each writer refuses one
 * anyway.
 */
export function trainingMarkRosterActions(
  isCourseSession: boolean,
  canConfigure: boolean,
  tripId: string,
) {
  if (isCourseSession || !canConfigure) return {};
  return {
    markTrainingDiveAction: markTrainingDiveAction.bind(null, tripId),
    clearTrainingDiveAction: clearTrainingDiveAction.bind(null, tripId),
  };
}

/**
 * The eLearning code action, once the course sells eLearning or the shop has pasted codes in (ADR
 * 20261120-course-elearning-codes); a course with neither has nothing to hand out.
 */
export function elearningCodesOffered<Action>(
  guests: {
    elearningCodes: { left: number; handedOut: number } | null;
    courseSellsElearning: boolean;
  },
  actions: { setElearningCodeAction?: Action },
): Action | undefined {
  const stock = guests.elearningCodes;
  if (!stock) return undefined;
  return guests.courseSellsElearning || stock.left + stock.handedOut > 0
    ? actions.setElearningCodeAction
    : undefined;
}
