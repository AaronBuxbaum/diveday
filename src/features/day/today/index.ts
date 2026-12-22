/** The shop home's queue, day spine and evening close-out (ADR 20260720-today-work-queue, ADR 20260804-day-closeout). Public surface; `pnpm check:architecture` keeps internals private. */

export { ACTION_KIND_META } from "./action-kind-meta";
export {
  assembleEveningClose,
  CLOSEOUT_STATUS_TONES,
  type CloseoutDeparture,
  type DayTakings,
  type EveningClose,
  type StationClose,
  tomorrowNoon,
} from "./closeout";
export {
  getDayCloseout,
  getPastDay,
} from "./closeout-reader";
export type { CrewReading } from "./day-money";
export { getDayPrintPage } from "./day-print-page";
export {
  assembleDaySpine,
  type DaySpine,
  type DayStation,
  type FactOfScale,
  factOfScaleFor,
  groupByDeparture,
  type NeedsYouReading,
  readNeedsYou,
  rowTone,
  type SpineDeparture,
  sortStationRows,
  spineIsQuiet,
  spineJobCount,
  weekBoatsNeedingCover,
  weekCrewAway,
} from "./day-spine";
export { pastDayStationNotes } from "./past-day-notes";
export { readQuietDaySuggestions } from "./quiet-day-suggestions";
export {
  canAcceptPayments,
  daySummaryBlocked,
  getShopHome,
} from "./shop-home";
export { diverBlockerAction, roleLensFor, type TodayAction } from "./today";
export {
  countBlockedDiversNextBoatDay,
  getShopDayDepartures,
  nextOfTodaysDepartures,
  todayNextDepartureTripId,
  todaysDepartures,
} from "./today-departure-reads";
export type { CrewedSessionSummary } from "./today-departure-summaries";
export { getTodayWork, withAgencyChecks } from "./today-reader";
