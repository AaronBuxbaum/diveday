import { isReadinessBlockerCode, READINESS_BLOCKERS } from "@/lib/boarding/readiness-blocker-codes";
import type { ChecklistDetailCode, DiverChecklistItem } from "@/lib/boarding/readiness-summary";
import type { DiverMessageKey, DiverTranslator } from "./messages";

/**
 * The checklist lines no blocker raises, to their diver-voiced sentence; a
 * blocker's own is its `checklistKey`. None need interpolation — the diver
 * checklist deliberately stays generic rather than naming a specific
 * certification level or specialty (that detail is for staff; see
 * `src/i18n/readiness-labels.ts`).
 */
const CHECKLIST_DETAIL_KEYS: Record<
  Exclude<ChecklistDetailCode, keyof typeof READINESS_BLOCKERS>,
  DiverMessageKey
> = {
  waiver_done: "ready.checklistDetail.waiverDone",
  certification_done: "ready.checklistDetail.certificationDone",
  certification_training_dive: "ready.checklistDetail.certificationTrainingDive",
  payment_done: "ready.checklistDetail.paymentDone",
  certification_multiple_needed: "ready.checklistDetail.certificationMultipleNeeded",
  setup_generic: "ready.checklistDetail.setupGeneric",
};

export function checklistDetailKey(code: ChecklistDetailCode): DiverMessageKey {
  return isReadinessBlockerCode(code)
    ? READINESS_BLOCKERS[code].checklistKey
    : CHECKLIST_DETAIL_KEYS[code];
}

export function checklistDetailText(t: DiverTranslator, item: DiverChecklistItem): string {
  return t(checklistDetailKey(item.detailCode));
}
