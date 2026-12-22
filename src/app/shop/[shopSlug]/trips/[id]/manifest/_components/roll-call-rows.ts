import { ROLL_CALL_ROW_TONE, rollCallRuleClass } from "@/components/row-tones";
import type { RollCallRecordedTone } from "@/lib/boarding/manifests";

export { rollCallRuleClass };

/** A printed roll-call row: the 4px state stripe on its leading edge, kept whole across a page break. */
export const ROLL_CALL_ROW_CLASS = "border-s-4 break-inside-avoid";

/**
 * **A paper row's tone** (visual review polish, B55): on the packet the
 * recorded state is a word on every row ("Boarded", with who and when), so a
 * boarded, left-ashore or uncalled row wears no fill, only the plain rule: a
 * day of boarded rows was the same green wash twelve times over. The two
 * alarms keep their tone on paper, because a blocked person and a person not
 * back aboard must stay visibly so on every list: not back aboard, and
 * blocked at the dock (aboard over a block included).
 */
export function paperRowTone(
  recordedTone: RollCallRecordedTone | null,
  blockedAtDock: boolean,
): string {
  if (recordedTone === "notBackAboard") return ROLL_CALL_ROW_TONE.notBackAboard;
  // The same precedence as `rollCallRowTone`: a block paints an uncalled row
  // and one boarded over it; a recorded "Not boarded" is said in words.
  if (blockedAtDock && (recordedTone === null || recordedTone === "boarded")) {
    return ROLL_CALL_ROW_TONE.blocked;
  }
  return "border-border-strong";
}

export const PAPER_ROW_CLASS =
  "flex w-full flex-nowrap items-center gap-2.5 py-1 ps-4 pe-2 text-start";
/** The box that holds a person's contact and gear on the live Deck. */
export const ROW_DISCLOSURE_PANEL_CLASS =
  "rounded-inset border border-border/70 bg-surface-sunken/50 p-3";
