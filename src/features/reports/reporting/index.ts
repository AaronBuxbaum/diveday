/** reporting public contract. Internals are imported only within this module. */

export type {
  MonthComparison,
  MonthlyReport,
  ReportTrip,
} from "./rules";
export {
  compareMonthlyReports,
  formatPercent,
  formatPercentChange,
  formatPointsChange,
  formatReportMoney,
  hasComparableBaseline,
  monthHasActivity,
  summarizeMonth,
  tripFillRate,
} from "./rules";
export type { CrewYear } from "./store";
export {
  bookingLeadTimes,
  canPersonViewShopReports,
  certifiedHere,
  crewCountsByTrip,
  crewYearFacts,
  earliestImportedFinancialHistoryDate,
  earliestReportedTripStart,
  getMonthlyReport,
  getShopYear,
  getYearMonthInputs,
  getYearToDate,
  pagedMonthlyReportTrips,
} from "./store";
