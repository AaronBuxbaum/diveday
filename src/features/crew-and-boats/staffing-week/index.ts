/** staffing-week public contract. Internals are imported only within this module. */

export { filterStaffWeek, staffSchedulePerson } from "./filter";
export type {
  PlacedGap,
  PlacedTrip,
  StaffGapCode,
  StaffWeek,
  StaffWeekDay,
  TripMeeting,
  WeekGap,
  WeekPerson,
  WeekShift,
} from "./rules";
export {
  crewGapFor,
  GAP_TONE,
  type GapCover,
  gapWithCover,
  personWeekTotals,
  staffWeek,
} from "./rules";
