/** reporting public contract. Internals are imported only within this module. */

export {
  crewCountsByTrip,
  pagedMonthlyReportTrips,
} from "./report-trips";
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
export {
  canPersonViewShopReports,
  getMonthlyReport,
} from "./store";
export type { CrewYear } from "./year";
export {
  bookingLeadTimes,
  certifiedHere,
  crewYearFacts,
  earliestImportedFinancialHistoryDate,
  earliestReportedTripStart,
  getShopYear,
  getYearMonthInputs,
  getYearToDate,
} from "./year";
