/**
 * Departures — the public surface.
 *
 * This file is the whole importable contract: everything the rest of the app
 * reaches for is `@/db/trips/trips`, never a `trips-*` sibling. The implementation is
 * split along the seams a reader actually navigates by, so a change to one of
 * them is a change to one file:
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `./trips-create.ts` | materializing a departure — dives, meeting windows, readiness requirements |
 * | `./trips-series.ts` | recurring series: create, extend the horizon, apply details across, cancel the run |
 * | `./trips-record.ts`, `./trips-record-reads.ts`, `./trips-record-status.ts` | one departure's own record: read it, edit details/dives/conditions/status |
 * | `./trips-schedule.ts` | the schedule builder's move / copy / remove and their refusals |
 * | `./trips-live.ts` | `notRehearsal(trips)`, the where-clause every outward read carries |
 * | `./trips-minimum.ts` | the minimum-head-count sweep: cancel what did not fill by its own deadline |
 * | `./trips-crew.ts`, `./trips-crew-reads.ts`, `./trips-crew-standing.ts`, `./trips-crew-clashes.ts` | who is working it, the guards on changing that, and crew booked on two at once |
 * | `./trips-clashes.ts` | two departures in each other's way: the overlap rule, and one hull on two at once |
 * | `./trips-manifest.ts` | who is on it: bookings, wait list, contacts |
 * | `./trip-primary-site.ts` | `tripPrimarySiteId`, the one projection of `trip_dives` to "the trip's site" |
 * | `./trips-queries.ts`, `./trips-upcoming.ts`, `./trips-sessions.ts`, `./trips-week-board.ts` | reading the board: schedule lists, aggregates, a course's sessions, the week board |
 *
 * The trip page's surface readers (`trip-page.ts`, over `trip-overview.ts`,
 * `trip-guests.ts` and their `trip-shared-reads.ts`; `trip-prep.ts`) are not
 * part of the aggregate: they answer one page each and are imported by name.
 *
 * Nothing outside `src/db` imports a `trips-*` sibling directly
 * (`check:architecture`); the db siblings import each other by file so the
 * barrel never sits in a cycle.
 *
 * Adding a function to a sibling does not publish it — name it here too. That
 * is deliberate: `trips-create.ts` in particular also exports the
 * materialization primitives its siblings share (`insertTripInstance`,
 * `resolveCourse`, …), and those must stay internal so no caller can assemble a
 * trip without the rows that make it readable as a safety document.
 */

export { tripPrimarySiteId } from "./trip-primary-site";
export {
  type BoatClash,
  boatClashes,
  boatClashesByTrip,
  boatMoveClashes,
  type DepartureWindow,
  legWindow,
  proposedDepartureWindows,
} from "./trips-clashes";
export {
  createTrip,
  createTripOrRefusal,
  type NewTrip,
  type TripDiveDraft,
} from "./trips-create";
export {
  applyTripCrewChange,
  changeTripCrew,
  changeTripCrewOutcome,
  listCrewMoveTargets,
  moveTripCrewMember,
  setTripCrew,
  type TripCrewChange,
  type TripCrewMemberInput,
} from "./trips-crew";
export {
  type CrewClash,
  crewClashes,
  crewClashesByTrip,
  crewMoveConflicts,
  getTripCrewIds,
} from "./trips-crew-clashes";
export {
  countCrewDeparturesNotHome,
  getTripCrewAssignments,
  getTripCrewAssignmentsByTrip,
  listCrewableStaff,
  listStaff,
  type StaffPerson,
  tripCrewByTrip,
} from "./trips-crew-reads";
export { applyCrewSwap, swapTripCrew } from "./trips-crew-swap";
export {
  livePublicTripForShop,
  noDepartureOrNotRehearsal,
  notRehearsal,
  type RealDepartures,
  realDepartures,
} from "./trips-live";
export {
  getTripRoster,
  listTripDiverContacts,
  tripRosterOrder,
  tripRosterWhere,
} from "./trips-manifest";
export {
  cancelDeparturesBelowMinimum,
  listMinimumNotMetRecipients,
  listUntoldMinimumCallOffs,
  reinstateTrip,
  type SweptDeparture,
} from "./trips-minimum";
export {
  bookedDiversCount,
  countShopTrips,
  heldSeatCounts,
  listShopDayDepartures,
  listTripIdsInOfflineManifestWindow,
  seatHeld,
  seatNotCancelled,
  seatTaken,
  sellableCapacity,
  shopDayTripsWithCounts,
  takenSeatCounts,
  takenSeatCountsFor,
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
  tripDiveSiteSummaries,
  tripSellableSeatsSql,
  upcomingScheduleRange,
} from "./trips-queries";
export {
  editTrip,
  editTripSection,
  type TripPatch,
  type UpdateTripOutcome,
} from "./trips-record";
export {
  bookedDiverLanguages,
  getShopTripTitle,
  getTripDiveSitesPeek,
  getTripMeetingPointFields,
  getTripWithBooked,
  getTripWithBookedOnce,
  listTripDives,
  listTripDivesFor,
  listTripScheduleDays,
  offlineSyncTripsBelongToShop,
  type PublicCrewMember,
  publicCrewByTrip,
  type TripSitePeek,
  tripCrewSpokenLanguages,
  tripExistsForShop,
  tripPublicCrew,
} from "./trips-record-reads";
export { editTripConditions, setTripParticipantTerms, setTripStatus } from "./trips-record-status";
export {
  copyWeekFromYearBefore,
  countRollCallEvidence,
  DUPLICATE_BOAT_OUT_OF_SERVICE,
  deleteTrip,
  departuresWeekBefore,
  duplicateTrip,
  duplicateTripOrRefusal,
  moveTrip,
} from "./trips-schedule";
export {
  createTripSeries,
  createTripSeriesOrRefusal,
  isSeriesBoatOutOfService,
  type NewTripSeries,
} from "./trips-series";
export {
  applyDetailsToFutureSeries,
  cancelFutureSeriesTrips,
  cancelOffCadenceSeriesTrips,
  editSeriesCadence,
  setSeriesRepeat,
  setSeriesStandingCrew,
} from "./trips-series-edit";
export { getSeriesStandingCrew, getTripSeriesSummary } from "./trips-series-materialize";
export {
  getTripSeriesById,
  listOffCadenceSeriesTrips,
  listRunningPublicSeries,
  type RunningPublicSeries,
} from "./trips-series-reads";
export { rollAllSeriesForward, rollSeriesForward } from "./trips-series-roll";
export {
  listUpcomingSessionsForCourse,
  nextSessionStartByCourse,
  upcomingSessionsByCourse,
} from "./trips-sessions";
export {
  offsetUpcomingTripsWithCounts,
  openPublicFunDives,
  pagedUpcomingTripsWithCounts,
  SCHEDULE_PAGE_SIZE,
} from "./trips-upcoming";
export { weekBoard } from "./trips-week-board";
