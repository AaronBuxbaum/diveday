/**
 * Manifests — the door. Everything outside this folder imports `@/db/boarding/manifests`;
 * the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `build.ts` | one departure's manifests, checkpoint by checkpoint, with each row's causal context |
 * | `crew.ts` | who is on the crew list |
 * | `checkpoint-reads.ts` | the latest roll call per checkpoint, departure and after-dive reads by trip |
 * | `aboard-reads.ts` | who is unaccounted for, counted aboard or on the water |
 * | `roll-call-gates.ts` | the record outcome and the gates on an offline note |
 * | `roll-call.ts` | recording a diver's roll call |
 * | `crew-roll-call.ts` | recording a crew member's roll call |
 */

export {
  departureRollCallForBooking,
  departureRollCallTakenTripIds,
  listCountedAboardBlockedByTrip,
  listDepartureBoardedBookingIds,
  listDepartureCrewRollCallByTrip,
  listUnaccountedForByTrip,
  type OnTheWater,
  onTheWaterByRollCall,
} from "./aboard-reads";
export { getTripManifest, getTripManifests } from "./build";
export {
  listAfterDiveRollCallByTrip,
  listBoardedAtAnyCheckpointByTrip,
  listDepartureBoardedByTrip,
  listDepartureRollCallByTrip,
  listStandingDepartureMarksByTrip,
  readAfterDiveRollCallByTrip,
  type StandingDepartureMark,
} from "./checkpoint-reads";
export {
  type CrewRollCallInput,
  type RecordCrewRollCallOutcome,
  recordCrewRollCall,
} from "./crew-roll-call";
export { recordRollCall, rollCallOpenOnTrip } from "./roll-call";
export {
  type RecordRollCallOutcome,
  withheldOfflineRollCallNoteDisposition,
} from "./roll-call-gates";
