/**
 * Agency checks — the door. Everything outside this folder imports
 * `@/lib/certifications/agency-check`; the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `query.ts` | which agencies are checked, and the lookup a check sends |
 * | `wording.ts` | the words an agency's page uses for a level, a listed card and a pass-over |
 * | `verdict.ts` | the verdict shape and how recent a check counts |
 * | `judge.ts` | reading an agency's page into a verdict on a level card |
 * | `listed.ts` | the nitrox and specialty cards an agency page lists |
 */

export { type AgencyPageInput, judgeAgencyPage } from "./judge";
export {
  type AgencyListedCard,
  type AgencyListedCardPageInput,
  agencyListedCards,
  DIVECHEK_RECORD,
  judgeAgencyListedCard,
} from "./listed";
export {
  AGENCY_CHECKS,
  type AgencyCheckMissing,
  type AgencyCheckQuery,
  agencyCheckLookup,
  agencyCheckOffered,
  agencyCheckQuery,
  alternateNameSplit,
  type CheckableAgency,
  isAgencyCheckableLevel,
  isCheckableAgency,
  isJudgedAgency,
  type JudgedAgency,
  NAME_OVERRIDE_MAX_LENGTH,
  nameOverride,
  splitFullName,
} from "./query";
export {
  AGENCY_CHECK_RECENT_MS,
  AGENCY_CHECK_VERDICT_LOG_EVENT,
  type AgencyCheckKeptVerdict,
  type AgencyCheckLast,
  type AgencyCheckVerdict,
  agencyCheckLast,
  checkedRecently,
} from "./verdict";
export {
  type AgencyListedKind,
  EVIDENCE_MAX_LENGTH,
  foldText,
  LEVEL_WORDING,
  LISTED_CARD_WORDING,
  PAGE_TEXT_MAX_LENGTH,
  RECORD_LINES,
} from "./wording";
