import { isReadinessBlockerCode, READINESS_BLOCKERS } from "@/lib/boarding/readiness-blocker-codes";
import type { ChecklistDetailCode, DiverChecklistItem } from "@/lib/boarding/readiness-summary";
import type { DiverMessageKey, DiverTranslator } from "./messages";

export function checklistDetailKey(code: ChecklistDetailCode): DiverMessageKey {
  return isReadinessBlockerCode(code)
    ? READINESS_BLOCKERS[code].checklistKey
    : `ready.checklistDetail.${code}`;
}

export function checklistDetailText(t: DiverTranslator, item: DiverChecklistItem): string {
  return t(checklistDetailKey(item.detailCode));
}
