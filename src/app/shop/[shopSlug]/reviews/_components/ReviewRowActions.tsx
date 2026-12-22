"use client";

import { createContext, type ReactNode, useActionState, useContext, useState } from "react";
import { RowMenu } from "@/components/RowMenu";
import { SubmitButton } from "@/components/SubmitButton";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { ListItemActions } from "@/components/ui/list-item-actions";
import { menuRowClass } from "@/components/ui/menu";
import type { NoticeTone } from "@/components/ui/tone";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { CrewThanksRuling } from "@/lib/after-the-dive/reviews";
import { type ReviewActionResult, reviewRowAction } from "../actions";
import { ReviewHideForm } from "./ReviewHideForm";

/** A row inside the "⋯" list: a list of acts, so no tick gutter. */
const MENU_ROW_CLASS = `${menuRowClass("quiet", { gutter: false })} whitespace-nowrap`;

/** The release control shares the same height and label protection. */
const REVIEW_SECONDARY_ACTION_CLASS = buttonClass({
  variant: "secondary",
  size: "sm",
  className: "whitespace-nowrap",
});

/** What the tap did, as a sentence and a tone — or nothing. */
function statusOf(
  result: ReviewActionResult,
  reviewId: string,
  t: ReturnType<typeof useStaffTranslations>,
): { tone: NoticeTone; text: string } | undefined {
  // One state serves the whole list, so a row reports only its own outcome.
  if (!result || result.reviewId !== reviewId) return undefined;
  if (result.ok) {
    if (result.effect === "hidden") return undefined;
    const text =
      result.effect === "published"
        ? t("reviews.notice.published")
        : result.effect === "standout"
          ? t("reviews.notice.standout")
          : result.effect === "thanks-held"
            ? t("reviews.notice.thanksHeld")
            : result.effect === "thanks-passed"
              ? t("reviews.notice.thanksPassed")
              : t("reviews.notice.standoutRemoved");
    return { tone: "success", text };
  }
  const text =
    result.reason === "reason-required"
      ? t("reviews.notice.reasonRequired")
      : result.reason === "note-required"
        ? t("reviews.notice.noteRequired")
        : result.reason === "note-too-long"
          ? t("reviews.notice.noteTooLong")
          : t("reviews.notice.error");
  return { tone: "danger", text };
}

/**
 * **The row action's state, held above the list rather than inside a row.** React reparents
 * nothing; it unmounts the row from the list it left and mounts a new one in the list it joined.
 */
const ReviewRowContext = createContext<{
  result: ReviewActionResult;
  run: (formData: FormData) => void;
} | null>(null);

/**
 * Holds the rows' one outcome, and draws **the hide's land-then-undo toast** once above the lists.
 */
export function ReviewRowProvider({ children }: { children: React.ReactNode }) {
  const t = useStaffTranslations();
  const [result, run] = useActionState(reviewRowAction, null);
  const undoReviewId = result?.ok && result.effect === "hidden" ? result.undoReviewId : undefined;
  return (
    <ReviewRowContext.Provider value={{ result, run }}>
      {undoReviewId ? (
        /* Undo posts back through the same action, so putting the review back
           lands in that row's own status region rather than anywhere else. */
        <UndoToast
          message={t("reviews.notice.hiddenToast")}
          action={run}
          fields={{ reviewId: undoReviewId, publish: "true" }}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : null}
      {children}
    </ReviewRowContext.Provider>
  );
}

function useReviewRow() {
  const context = useContext(ReviewRowContext);
  if (!context) throw new Error("Review row controls used outside their provider");
  return context;
}

/**
 * One review's action bar: publish, hide behind its reason picker, and the
 * standout toggle — all three posting the **same** action so one status region
 * can outlive any of them (see `reviewRowAction`).
 *
 * Nothing here navigates. Publishing a review used to redirect the whole page
 * to `?notice=published`, which threw a staffer working down a weekend's queue
 * back to the top of the list on every tap. Now the action revalidates and the
 * row settles where it is; the outcome renders on the bar the tap came from,
 * which is where docs/design/forms-and-controls.md puts it.
 *
 * Before hydration the forms still post natively and the writes still happen —
 * only the settle-in-place reporting needs the client.
 */
export function ReviewRowActions({
  reviewId,
  isPublished,
  isHidden,
  isStandout,
  canStandout,
  crewThanks,
  reasons,
  moreLabel,
}: {
  reviewId: string;
  isPublished: boolean;
  isHidden: boolean;
  isStandout: boolean;
  /** A published review with words of its own — a bare rating has nothing to feature. */
  canStandout: boolean;
  /**
   * The review carries a thanks to a crew member, with staff's ruling on it
   * (null while it waits); null without one.
   */
  crewThanks: { ruling: CrewThanksRuling | null } | null;
  reasons: readonly { value: string; label: string }[];
  /**
   * The disclosure's accessible name, naming the reviewer — twenty rows of "More" is twenty
   * identical links to anybody reading the page by its landmarks.
   */
  moreLabel: string;
}) {
  const t = useStaffTranslations();
  const { result, run: formAction } = useReviewRow();
  const status = statusOf(result, reviewId, t);
  // Hiding a review, and featuring one, are both rare.
  const hasQuietActs = !isHidden || canStandout || crewThanks !== null;
  // Whether the "⋯" panel shows the hide's reason picker instead of the list.
  const [hiding, setHiding] = useState(false);

  return (
    <>
      {/* The row's trailing slot, not a bar across the bottom of a card. */}
      <ListItemActions>
        {!isPublished ? (
          <form action={formAction} className="shrink-0">
            <input type="hidden" name="reviewId" value={reviewId} />
            <input type="hidden" name="publish" value="true" />
            <SubmitButton
              pendingLabel={t("words.busy.saving")}
              className={REVIEW_SECONDARY_ACTION_CLASS}
            >
              {isHidden ? t("reviews.republish") : t("reviews.publish")}
            </SubmitButton>
          </form>
        ) : null}
        {crewThanks && crewThanks.ruling === null ? (
          /* A waiting thanks reaches the crew only through this tap, so passing it on stands beside Publish, not in the menu. */
          <ThanksRulingForm reviewId={reviewId} ruling="passed" action={formAction}>
            <SubmitButton
              pendingLabel={t("words.busy.saving")}
              className={REVIEW_SECONDARY_ACTION_CLASS}
            >
              {t("reviews.passThanks")}
            </SubmitButton>
          </ThanksRulingForm>
        ) : null}
        {hasQuietActs ? (
          /* The rare acts are revealed, not standing. */
          <RowMenu
            label={moreLabel}
            panelClassName={hiding ? "w-72" : "w-48"}
            onClosed={() => setHiding(false)}
          >
            {(close) =>
              hiding ? (
                /*
                 * Hiding states a case, so it cannot be a bare button (ADR
                 * 20260813-review-moderation-has-a-floor).
                 */
                <ReviewHideForm
                  reviewId={reviewId}
                  action={formAction}
                  className="p-2"
                  reasons={reasons}
                />
              ) : (
                <>
                  {canStandout ? (
                    <form action={formAction} onSubmit={close}>
                      <input type="hidden" name="intent" value="standout" />
                      <input type="hidden" name="reviewId" value={reviewId} />
                      <input type="hidden" name="standout" value={isStandout ? "false" : "true"} />
                      <SubmitButton
                        pendingLabel={t("words.busy.saving")}
                        className={MENU_ROW_CLASS}
                      >
                        {isStandout ? t("reviews.removeStandout") : t("reviews.markStandout")}
                      </SubmitButton>
                    </form>
                  ) : null}
                  {crewThanks ? (
                    <ThanksRulingForm
                      reviewId={reviewId}
                      ruling={crewThanks.ruling === "held" ? "passed" : "held"}
                      action={formAction}
                      onSubmit={close}
                    >
                      <SubmitButton
                        pendingLabel={t("words.busy.saving")}
                        className={MENU_ROW_CLASS}
                      >
                        {crewThanks.ruling === "held"
                          ? t("reviews.passThanks")
                          : t("reviews.holdThanks")}
                      </SubmitButton>
                    </ThanksRulingForm>
                  ) : null}
                  {!isHidden ? (
                    <button
                      type="button"
                      className={MENU_ROW_CLASS}
                      onClick={() => setHiding(true)}
                    >
                      {t("reviews.hide")}
                    </button>
                  ) : null}
                </>
              )
            }
          </RowMenu>
        ) : null}
        {status ? (
          <FormStatus tone={status.tone} className="basis-full w-64 max-w-[70vw] justify-end">
            {status.text}
          </FormStatus>
        ) : null}
      </ListItemActions>
    </>
  );
}

/** One ruling on a review's thanks to the crew, posted as the row's `crew-thanks` intent. */
function ThanksRulingForm({
  reviewId,
  ruling,
  action,
  onSubmit,
  children,
}: {
  reviewId: string;
  ruling: CrewThanksRuling;
  action: (formData: FormData) => void;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  return (
    <form action={action} onSubmit={onSubmit} className="shrink-0">
      <input type="hidden" name="intent" value="crew-thanks" />
      <input type="hidden" name="reviewId" value={reviewId} />
      <input type="hidden" name="ruling" value={ruling} />
      {children}
    </form>
  );
}
