import {
  addInternalNoteAction,
  deleteInternalNoteAction,
  restoreInternalNoteAction,
} from "../notes-actions";

/**
 * The departure's internal notes on the Trip page, bound to this departure:
 * write one, delete it softly, and put it back from the undo line.
 */
export function noteRosterActions(tripId: string) {
  return {
    addInternalNoteAction: addInternalNoteAction.bind(null, tripId),
    deleteInternalNoteAction: deleteInternalNoteAction.bind(null, tripId),
    restoreInternalNoteAction: restoreInternalNoteAction.bind(null, tripId),
  };
}
