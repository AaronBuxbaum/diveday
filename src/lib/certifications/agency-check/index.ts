/**
 * Agency checks — the door. Everything outside this folder imports
 * `@/lib/certifications/agency-check`; the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `query.ts` | which agencies are checked, and the lookup a check sends |
 * | `wording.ts` | the words an agency's page uses for a level, a listed card and a pass-over |
 * | `verdict.ts` | the verdict shape and how recent a check counts |
 * | `judge.ts` | reading an agency's page into a verdict on a level card, by its lines (`page-text.ts`), names (`name-lines.ts`) and records (`record-words.ts`) |
 * | `listed.ts` | the nitrox and specialty cards an agency page lists |
 */

export { judgeAgencyPage, matchShowsNumber } from "./judge";
export {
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
  declaredCardLookup,
  isAgencyCheckableLevel,
  isCheckableAgency,
  isJudgedAgency,
  type JudgedAgency,
  nameOverride,
} from "./query";
export {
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
