/** safety-report public contract. Internals are imported only within this module. */

export type { SafetyMonth } from "./rules";

export {
  canPersonViewShopReports,
  earliestReportedTripStart,
  getSafetyPage,
  listStaffCredentials,
} from "./store";
