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
 * A course session's acts of teaching on the Trip page, bound to this departure; Certify only for a
 * staffer who may certify a student. The materials tick is drawn
 * per seat only when the course carries materials (`TripGuests.courseHasMaterials`, ADR
 * 20261008-course-learning-materials).
 */
export function courseRosterActions(
  isCourseSession: boolean,
  mayCertifyStudent: boolean,
  tripId: string,
) {
  if (!isCourseSession) return {};
  return {
    certifyDiverAction: mayCertifyStudent
      ? certifyDiverFromRosterAction.bind(null, tripId)
      : undefined,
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
 * Mark and clear a training dive on a charter seat, bound only where both can be used: a departure
 * that is not itself a course session, for a staffer who may configure trips (owner, manager,
 * instructor).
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
