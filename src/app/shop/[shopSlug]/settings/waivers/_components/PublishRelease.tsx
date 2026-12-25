"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ChoiceRow } from "@/components/ui/form";
import { groupLabelClass } from "@/components/ui/group-label";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { OPERATIONAL_HORIZON_DAYS } from "@/lib/day/operational-window";

/**
 * **Materiality is a recorded choice, and then there is one act** (ADR
 * 20260827-people-not-lists, decision 4; the language is ADR
 * 20260827-clearwater-surface-language).
 *
 * What stood here was two same-weight buttons with no default — "Publish —
 * signatures need renewing" beside "Publish wording correction" — each arming
 * its own confirm. A staffer met two near-destructive controls and had to read
 * both labels to work out which one they meant, and whichever they pressed,
 * the app learned the answer from *which button was tapped* rather than from
 * anything they said.
 *
 * H-20260822-may-shop-explicitly-declare asks for two explicit choices, so the choice is now the input: a radio
 * pair the form cannot be submitted without, whose material option states its
 * own cost in standing signatures, and one **Publish** beneath. The count is
 * in front of the staffer before the tap either way — it always was — but now it sits on the option
 * they have to select rather than in a
 * message that appears after they have already decided.
 *
 * Three things this component owns, and `PublishRelease.test.tsx` pins each:
 *
 * - **No submit without a choice while signatures stand.** Both radios carry
 *   `required`, so the form is invalid until one is picked. That is the
 *   browser's own gate; `saveWaiverAction` re-checks server-side, because a
 *   POST straight at the action never met this component (ADR 20260824-migrate-staff-auth-to-better-auth).
 * - **The double tap survives on the material path only.** A wording
 *   correction costs nothing and gets no ceremony; a material publish
 *   invalidates every standing signature at once and keeps its second
 *   deliberate gesture (`InlineConfirm`), whose label repeats what it is about
 *   to cost. It takes `InlineConfirm`'s default `autoResetMs` — off. That
 *   option exists for a compact trigger with no visible way out (sign out, in
 *   a header menu); this one sits directly beneath the radio pair, and picking
 *   "a correction" replaces the armed button with a plain Publish, so the way
 *   out is on screen and one tap away. Escape and a blur already disarm it.
 *   A wall clock here bought nothing and cost determinism: the armed state is
 *   photographed (`waiver-materiality-choice` in `e2e/visual-staff-office.spec.ts`), and a
 *   `setTimeout` runs on the runner's real clock — the e2e fleet freezes
 *   `Date`, not timers — so an 8-second arm was racing a two-viewport capture
 *   whose own budgets are measured in tens of seconds. Two baselines from one
 *   commit, and an armed/disarmed diff is exactly the kind a reviewer waves
 *   through.
 * - **With no standing signatures there is no choice to make.** Nothing is at
 *   risk, so the radios do not render and Publish stands alone — the same
 *   condition the old two-button fork used, kept exactly.
 *
 * - **An edit to the questions alone has its own words** (dive-domain review
 *   2, S1). "A correction: wording only" is not what an owner who added "How
 *   did you hear about us?" did, and the only option that sounded like adding
 *   something sent the whole roster back to sign. When the release text is
 *   unchanged and only the list moved, the pair says what each choice does to
 *   standing signers instead: a correction keeps them and does not ask them
 *   the new questions until they sign again; a material change sends everyone
 *   back. The choice stays explicit and the exposure count stays on the
 *   material option: only the words change, and materiality is never
 *   inferred from which part changed.
 */
export type StandingExposure = { divers: number; boardingSoon: number };
/** The two answers `saveWaiverAction` accepts, and the only two this posts. */
export type Materiality = "material" | "non-material";

function MaterialityChoice({
  value,
  title,
  detail,
  checked,
  onChoose,
}: {
  value: Materiality;
  title: string;
  detail: string;
  checked: boolean;
  onChoose: (value: Materiality) => void;
}) {
  // The rules are on a wrapper, not the row: a radio row is rounded for its
  // focus ring and bleeds 8px either side (`ChoiceRow`), which would curl a
  // rule's ends and push it past the column. The 12px between rule and words
  // is split 6px either side of the row's edge, so the ring's 5px clears the
  // rule.
  return (
    <div className="border-t border-border py-1.5 last:border-b">
      <ChoiceRow
        type="radio"
        name="material"
        value={value}
        checked={checked}
        onChange={() => onChoose(value)}
        // The gate, in the platform: a radio group with nothing selected makes
        // the form invalid, so Publish cannot post a materiality the staffer
        // never stated. `saveWaiverAction` refuses the same shape again.
        required
        className="py-1.5"
      >
        <span className="block text-base font-medium">{title}</span>
        <span className="mt-0.5 block text-sm text-muted">{detail}</span>
      </ChoiceRow>
    </div>
  );
}

export function PublishRelease({
  atRisk,
  questionsOnly,
  initialChoice = null,
}: {
  /** Divers whose signature stands on the current release, and those boarding soon. */
  atRisk: StandingExposure;
  /** The release text is as published and only the questions changed. */
  questionsOnly: boolean;
  /** The choice a refused publish carried, so it stands again beside the text. */
  initialChoice?: Materiality | null;
}) {
  const [choice, setChoice] = useState<Materiality | null>(initialChoice);
  const t = useStaffTranslations();
  const publishClass = buttonClass();

  // A row wrapper on both branches, so the button keeps its own width inside
  // the column rather than stretching to the release textarea's.
  const publishButton = (
    <div className="flex flex-wrap items-center gap-3">
      <SubmitButton pendingLabel={t("waiversStaff.pendingLabel")} className={publishClass}>
        {t("waiversStaff.publish.action")}
      </SubmitButton>
    </div>
  );

  if (atRisk.divers === 0) return publishButton;

  const cost = t(
    questionsOnly
      ? "waiversStaff.publish.materialQuestionsDetail"
      : "waiversStaff.publish.materialDetail",
    { count: atRisk.divers },
  );
  const boardingSoon =
    atRisk.boardingSoon > 0
      ? ` ${t("waiversStaff.publish.materialBoarding", {
          count: atRisk.boardingSoon,
          days: OPERATIONAL_HORIZON_DAYS,
        })}`
      : "";

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="min-w-0">
        <legend className={groupLabelClass()}>{t("waiversStaff.publish.choiceLegend")}</legend>
        <div className="mt-2">
          <MaterialityChoice
            value="non-material"
            title={
              questionsOnly
                ? t("waiversStaff.publish.correctionQuestions")
                : t("waiversStaff.publish.correction")
            }
            detail={
              questionsOnly
                ? t("waiversStaff.publish.correctionQuestionsDetail")
                : t("waiversStaff.publish.correctionDetail")
            }
            checked={choice === "non-material"}
            onChoose={setChoice}
          />
          <MaterialityChoice
            value="material"
            title={
              questionsOnly
                ? t("waiversStaff.publish.materialQuestions")
                : t("waiversStaff.publish.material")
            }
            detail={`${cost}${boardingSoon}`}
            checked={choice === "material"}
            onChoose={setChoice}
          />
        </div>
      </fieldset>
      {choice === "material" ? (
        <div className="flex flex-wrap items-center gap-3">
          <InlineConfirm
            triggerLabel={t("waiversStaff.publish.action")}
            confirmLabel={t("waiversStaff.publish.confirm", { count: atRisk.divers })}
            pendingLabel={t("waiversStaff.pendingLabel")}
            triggerClassName={publishClass}
            // Armed, the button says what it is about to cost rather than repeating "Publish" in a
            // second colour — the word carries the state, the tone only weights it.
            confirmClassName={buttonClass({ variant: "danger" })}
          />
        </div>
      ) : (
        publishButton
      )}
    </div>
  );
}
