import type { PrintedMedicalAlerts } from "@/db/safety/medical-alerts";
import {
  markMissingSubjectFoundAction,
  raiseMissingDiverAlertAction,
  startMissingDiverReportAction,
} from "../../incidents/actions";
import {
  addBuddyTeamMemberAction,
  addManifestPrivateNoteAction,
  answerSnagAction,
  crewRollCallAction,
  dissolveBuddyTeamAction,
  formBuddyTeamAction,
  markTripCaughtUpAction,
  noteSnagAction,
  preDepartureCheckAction,
  removeBuddyTeamMemberAction,
  rollCallAction,
  setTripStageAction,
  teamUpPartiesAction,
} from "../actions";
import { recordDeckCountAction } from "../deck-count-action";
import { recordDiveParticipationAction } from "../dive-participation-action";
import type { ManifestActionContext } from "../manifest-bound";
import {
  emergencyShowSeatMedicalAlertAction,
  showSeatMedicalAlertAction,
} from "../medical-alert-action";

/**
 * **Every mutation on this page, bound once to the departure and checkpoint it
 * is about** (`../manifest-bound.ts`). Each action re-proves what it is handed
 * rather than believing it, and builds every path from the session's shop.
 */
export function bindManifestActions(
  actionContext: ManifestActionContext,
  /** Whether the reader may start an incident report here (`mayStartTripIncidentReport`). */
  reader: {
    mayStartIncidentReport: boolean;
    /** Seats and crew whose owners were alerted and who are not found yet. */
    alerted?: ReadonlySet<string>;
    /** Whether the reader may read the medical alerts on this departure. */
    mayReadMedicalAlerts?: boolean;
    /** Whether to offer them in an emergency instead, until the trip's days end. */
    mayEmergencyReadMedicalAlerts?: boolean;
  } = { mayStartIncidentReport: false },
  /**
   * The words, only when "Print with medical alerts" composed the packet's
   * manifest sheet: an argument, never a URL value.
   */
  printedMedicalAlerts?: PrintedMedicalAlerts,
) {
  const { tripId } = actionContext;
  return {
    rollCall: rollCallAction.bind(null, actionContext),
    crewRollCall: crewRollCallAction.bind(null, actionContext),
    // The count on deck belongs to the checkpoint that is open.
    recordDeckCount: recordDeckCountAction.bind(null, actionContext),
    // A participation note is about the dive this checkpoint follows.
    recordDiveParticipation: recordDiveParticipationAction.bind(null, actionContext),
    // The note carries its own checkpoint and the action re-proves it, so this
    // one takes the narrower context that has none.
    addPrivateNote: addManifestPrivateNoteAction.bind(null, { tripId }),
    // *Got it* is checkpoint-independent — the strip is about the departure,
    // not about which list is open — so it takes the narrower context.
    markTripCaughtUp: markTripCaughtUpAction.bind(null, { tripId }),
    // Same narrower context as the note above: the checklist is checkpoint-
    // independent, so its action re-proves nothing about which one was open.
    preDepartureCheck: preDepartureCheckAction.bind(null, { tripId }),
    // A snag is about the boat, not the checkpoint: the same narrower context.
    noteSnag: noteSnagAction.bind(null, { tripId }),
    answerSnag: answerSnagAction.bind(null, { tripId }),
    setTripStage: setTripStageAction.bind(null, { tripId }),
    // A row's two missing-diver controls, the row binding its own seat; none
    // for a reader who may not start a report. Each write re-checks.
    missingDiver: {
      // "Start a missing diver report".
      startMissingDiverReport: reader.mayStartIncidentReport
        ? startMissingDiverReportAction.bind(null, { tripId })
        : null,
      // "Missing diver, alert owners now".
      raiseMissingDiverAlert: reader.mayStartIncidentReport
        ? raiseMissingDiverAlertAction.bind(null, { tripId })
        : null,
      // "Found", on a row whose owners were alerted and which is marked back
      // aboard; the write refuses while it is not.
      markMissingSubjectFound: reader.mayStartIncidentReport
        ? markMissingSubjectFoundAction.bind(null, { tripId })
        : null,
      missingAlerted: reader.alerted ?? new Set<string>(),
    },
    // What a diver row's medical alert block is handed (`DiverRollCallContext`).
    medicalAlert: {
      // One seat's "Show the alert", only for a reader allowed the words here;
      // the action re-checks and records the read before it answers.
      showMedicalAlert: reader.mayReadMedicalAlerts
        ? (bookingId: string) => showSeatMedicalAlertAction.bind(null, { tripId, bookingId })
        : undefined,
      // One seat's "Emergency: show the alert", only for a reader the crew rule
      // refuses until the trip's days end; the action decides and records every confirm.
      emergencyShowMedicalAlert:
        !reader.mayReadMedicalAlerts && reader.mayEmergencyReadMedicalAlerts
          ? (bookingId: string) =>
              emergencyShowSeatMedicalAlertAction.bind(null, { tripId, bookingId })
          : undefined,
      // The words, only when "Print with medical alerts" composed the sheet.
      printedMedicalAlerts,
    },
    // Named as `BuddyTeamsPanel` takes them, so the page hands them on whole.
    buddyTeams: {
      formBuddyTeamAction: formBuddyTeamAction.bind(null, actionContext),
      teamUpPartiesAction: teamUpPartiesAction.bind(null, actionContext),
      addBuddyTeamMemberAction: addBuddyTeamMemberAction.bind(null, actionContext),
      removeBuddyTeamMemberAction: removeBuddyTeamMemberAction.bind(null, actionContext),
      dissolveBuddyTeamAction: dissolveBuddyTeamAction.bind(null, actionContext),
    },
  };
}
