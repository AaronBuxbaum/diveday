"use client";

import { useTranslations } from "next-intl";
import {
  WAIVER_RAIL_ORDER,
  type WaiverRailProgress,
  type WaiverRailSegmentId,
} from "./waiver-rail";

/**
 * **The waiver's step rail** — ADR 20260827-the-divers-thread, decision 5
 * (slice 7e): "the three steps stand under a quiet step rail (Release ·
 * Medical · Sign) that says where you are".
 *
 * The page it sits on is a wall by construction: a full legal release, then
 * eleven medical questions, then a signature — a thousand pixels of scroll
 * before the diver reaches anything they can finish, with nothing anywhere
 * saying how much of it is behind them. The rail is that one sentence, and it
 * is deliberately *only* that sentence: the step names, the current one bold, and a count.
 *
 * Three rules it keeps, each of which a reviewer should be able to check in
 * one read:
 *
 * - **It is not a navigator on first pass.** The segments are plain text until
 *   a refusal names a field one of them owns, and only then does that one
 *   segment become an anchor back to it — which is the moment it is worth
 *   having, because a refused submit lands the reader at the top of the page
 *   and the thing to fix is hundreds of pixels down. Nothing here ever links
 *   *forward*: a diver cannot skip the release by tapping "Sign".
 * - **It says nothing about medical outcomes.** The count is steps, never
 *   answers, and no segment carries a clearance judgment — the waiver and
 *   medical wording freeze (H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit) covers every word on this page, and
 *   `QuestionnaireOutcome` is the one place that speaks about answers at all.
 *   Declining to settle a step is not a judgment about it: the rail is told a
 *   step is still open and draws an open ring, and the page above it is what
 *   says why.
 * - **Weight and words, never colour alone.** The rail is one progress line, "Release · Medical ·
 *   Questions · Sign", with no marks: the step the diver is on is bold and
 *   `aria-current="step"`, and the rail's own "N of 3 done" states the
 *   aggregate in words beside it. The radio-style rings read as controls on
 *   a page full of real radios.
 *
 * It only draws: {@link WaiverPacing} computes the live state from the questionnaire's own radios
 * and hands it over, and the completed state hands over its own, at 3 of 3, or at 2 with Medical
 * still open when the record is on a hold. The counting rule is `waiver-rail.ts`.
 */

/** The rail's own hook, named here so a spec and a test cannot drift from it. */
export const WAIVER_RAIL_TEST_ID = "waiver-step-rail";

export function WaiverStepRail({
  progress,
  anchors,
  className = "",
}: {
  progress: WaiverRailProgress;
  /** Same-page anchors, populated **only** for a segment a refusal has just named. */
  anchors?: Partial<Record<WaiverRailSegmentId, string>>;
  className?: string;
}) {
  const t = useTranslations("waiver.rail");
  // Questions is a step only on a release that asks the shop's own.
  const steps = WAIVER_RAIL_ORDER.filter((id) => progress[id] !== null);
  // The step the diver is on: the first one still open, and none once the
  // waiver is signed (a held Medical on a signed record is open, not current).
  const current = progress.sign ? undefined : steps.find((id) => !progress[id]);
  return (
    // Hairlines on the page background, no card and no fill: this is a line of
    // orientation, not a panel (ADR 20260827-clearwater-surface-language —
    // elevation is earned, and a rail that floats is a rail competing with the
    // release it introduces).
    //
    // Deliberately not a live region. The sticky questionnaire counter below
    // already announces its running count politely, and a second region
    // re-announcing "1 of 3 done" on the same keystroke is two interruptions
    // for one fact.
    //
    // 16px before the count, where the steps keep 20px between them: at 390
    // the row needs 368px of the 370px column, where 20px needed 372 and sent
    // the count to a line of its own. The count is spread to the row's end
    // rather than pushed there by a margin, so a count that does wrap (360, a
    // longer language) starts its line at the left edge (K-533).
    <div
      data-testid={WAIVER_RAIL_TEST_ID}
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-border py-3 ${className}`.trim()}
    >
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {steps.map((id, index) => {
          const settled = progress[id] === true;
          const label = t(id);
          const anchor = anchors?.[id];
          const isCurrent = id === current;
          const tone = isCurrent
            ? "font-semibold text-foreground"
            : settled
              ? "text-foreground"
              : "text-muted";
          // A flex box, not a block, so the label and its middot sit on one line box.
          return (
            <li
              key={id}
              data-rail-step={id}
              aria-current={isCurrent ? "step" : undefined}
              className={`flex items-center gap-x-2 ${tone}`}
            >
              {index > 0 ? (
                <span aria-hidden="true" className="font-normal text-muted">
                  ·
                </span>
              ) : null}
              {settled ? (
                // A drawn check on a settled step, never a ring on an open one:
                // the step's state by shape as well as ink (B56 review).
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="size-3.5 shrink-0"
                  data-rail-done=""
                >
                  <path d="M3 8.5l3 3 7-7" />
                </svg>
              ) : null}
              {anchor ? (
                <a
                  href={`#${anchor}`}
                  className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 hover:no-underline"
                >
                  {label}
                </a>
              ) : (
                <span>{label}</span>
              )}
              {/* Never by ink alone (dive-domain review, B56). */}
              <span className="sr-only">{`, ${settled ? t("done") : t("open")}`}</span>
            </li>
          );
        })}
      </ol>
      <span className="text-sm text-muted tabular-nums">
        {t("progress", { done: progress.done, total: progress.total })}
      </span>
    </div>
  );
}
