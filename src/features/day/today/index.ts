/**
 * today — the shop home's work queue, its day spine and the evening close-out:
 * the one module that reads every other one (ADR 20260720-today-work-queue,
 * ADR 20260804-day-closeout).
 *
 * This file is the module's entire public surface: nothing outside
 * `src/features/day/today/` may import its internals, and `pnpm check:architecture`
 * enforces that. See ./README.md for the contract.
 */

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
