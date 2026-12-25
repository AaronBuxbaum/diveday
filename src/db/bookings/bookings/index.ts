/**
 * Bookings — the door. Everything outside this folder imports `@/db/bookings/bookings`;
 * the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `types.ts` | the request, outcome and refusal shapes |
 * | `create.ts` | the booking doors: one seat, a party, a seat added to a party, a walk-in |
 * | `seat-write.ts`, `walk-in.ts` | the capacity transaction under the trip lock: the seat row, its person, its gate |
 * | `course-seats.ts` | course student caps and the trip-admission read |
 * | `packages.ts` | dive-package coverage settled and released with a seat |
 * | `reads.ts` | small reads of one booking |
 * | `restore.ts` | putting a cancelled seat back |
 * | `move.ts` | moving a seat or a party to another departure |
 * | `participant-type.ts` | changing a seat between diver, snorkeler and rider |
 * | `cancel.ts` | staff cancel, self-cancel and the party that goes with a lead |
 * | `identity.ts` | confirming or splitting who a held seat is |
 * | `holds.ts` | expiring group holds |
 * | `diver-details.ts` | the facts a diver adds to their own seat |
 */

export {
  cancelBooking,
  type PartyCancelOutcome,
  partySeatGoesWithLead,
  previewPartyCancel,
  selfCancelBooking,
} from "./cancel";
export {
  courseSeatRefusal,
  courseStudentSeatCap,
  tripAdmissionFor,
  tripAdmissionsFor,
  tripCourseCrewCounts,
  tripCourseCrewCountsFor,
} from "./course-seats";
export {
  addPartySeat,
  createBooking,
  createBookingParty,
} from "./create";
export {
  confirmCarriedFacts,
  getBookingPickupTime,
  setBookingDietaryNote,
  setBookingDiveIntent,
  setBookingHotelPickup,
  setBookingLastDived,
  setBookingPickupDetails,
  setBookingReEntryAsk,
} from "./diver-details";
export { expireGroupHolds } from "./holds";
export {
  confirmBookingIdentity,
  movableSameNameSeats,
  type SameNameHeldSeat,
  sameNameHeldSeats,
  splitBookingIdentity,
} from "./identity";
export {
  listSeatMoveTargets,
  type MoveBookingOutcome,
  type MoveBookingRefusal,
  moveBooking,
  moveParty,
} from "./move";
export { releasePackageCoverageForBooking, settleConfirmedPackageCoverage } from "./packages";
export { setBookingParticipantType } from "./participant-type";
export { getBookingForTrip, getShopBookingTripId } from "./reads";
export { type RestoreBookingOutcome, restoreBooking } from "./restore";
export type {
  BookingOutcome,
  BookingRefusal,
  BookingRequest,
  FreshPersonDetails,
} from "./types";
