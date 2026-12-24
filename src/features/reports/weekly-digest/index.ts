/**
 * weekly-digest — the Monday email to owners and staff: last week's numbers,
 * this week's boats and what Today says is overdue.
 *
 * This file is the module's entire public surface: nothing outside
 * `src/features/reports/weekly-digest/` may import its internals, and
 * `pnpm check:repo architecture` enforces that. See ./README.md for the contract.
 */

export {
  previewWeeklyDigest,
  sendDueWeeklyDigests,
} from "./digest";

export {
  readWeeklyDigestChoice,
  resolveWeeklyDigestUnsubscribeToken,
  setWeeklyDigestChoice,
  turnOffWeeklyDigestByToken,
} from "./store";
