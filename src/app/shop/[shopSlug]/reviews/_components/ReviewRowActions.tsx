// i18n-exempt-file: every visible label arrives as an already-translated prop.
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
import type { CrewThanksRuling } from "@/lib/after-the-dive/reviews";
import { type ReviewActionResult, reviewRowAction } from "../actions";
import { ReviewHideForm } from "./ReviewHideForm";

/**
 * Every word this control renders, translated on the server ahead of it —
 * staff client components take their words as props and never translate
 * (ADR 20260730-staff-copy-localization).
 */
export type ReviewRowCopy = {
  publish: string;
  /** The same act on a review the shop took down — "Republish", not "Publish". */
  republish: string;
  saving: string;
  hide: string;
  hideConfirm: string;
  hideReasonLabel: string;
  hideReasonPlaceholder: string;
  hideNoteLabel: string;
  holdThanks: string;
  passThanks: string;
  markStandout: string;
  removeStandout: string;
  hiddenToast: string;
  undo: string;
  undoPending: string;
  dismiss: string;
  /** The outcome sentences, by the code the action answers with. */
  published: string;
  standout: string;
  standoutRemoved: string;
  thanksHeld: string;
  thanksPassed: string;
  reasonRequired: string;
  noteRequired: string;
  noteTooLong: string;
  error: string;
};

/** A row inside the "⋯" list: a list of acts, so no tick gutter. */
const MENU_ROW_CLASS = `${menuRowClass("quiet", { gutter: false })} whitespace-nowrap`;

/** The release control shares the same height and label protection. */
const REVIEW_SECONDARY_ACTION_CLASS = buttonClass({
  variant: "secondary",
  size: "sm",
  className: "whitespace-nowrap",
});

/**
 * What the tap did, as a sentence and a tone — or nothing.
 *
 * A successful **hide** deliberately returns nothing: the land-then-undo toast
 * is that outcome's confirmation, and a second sentence in the row beside it
 * would be the same news twice, one of them without the Undo that is the whole
 * point of announcing it.
 */
function statusOf(
  result: ReviewActionResult,
  reviewId: string,
  copy: ReviewRowCopy,
): { tone: NoticeTone; text: string } | undefined {
  // One state serves the whole list, so a row reports only its own outcome.
  if (!result || result.reviewId !== reviewId) return undefined;
  if (result.ok) {
    if (result.effect === "hidden") return undefined;
    const text =
      result.effect === "published"
        ? copy.published
        : result.effect === "standout"
          ? copy.standout
          : result.effect === "thanks-held"
            ? copy.thanksHeld
            : result.effect === "thanks-passed"
              ? copy.thanksPassed
              : copy.standoutRemoved;
    return { tone: "success", text };
  }
  const text =
    result.reason === "reason-required"
      ? copy.reasonRequired
      : result.reason === "note-required"
        ? copy.noteRequired
        : result.reason === "note-too-long"
          ? copy.noteTooLong
          : copy.error;
  return { tone: "danger", text };
}

/**
 * **The row action's state, held above the list rather than inside a row.**
 *
 * The same reasoning as `PublishAllProvider`, one scale up, and the reason the
 * row's own `useActionState` had to leave: this page renders three independent
 * `<ul>`s — waiting, published, hidden — and the *whole point* of every control
 * in the bar is to move a review from one of them to another. React reparents
 * nothing; it unmounts the row from the list it left and mounts a new one in
 * the list it joined. So a state living in the row was destroyed by exactly the
 * act it existed to report: publish a waiting review and the confirmation, the
 * refusal and the hide's Undo all vanished with the `<li>`, silently, on the
 * three surfaces a moderator uses most.
 *
 * Hoisted here it outlives the move. One state serves every row, so each row
 * matches `result.reviewId` against its own before saying anything — see
 * `statusOf`.
 */
const ReviewRowContext = createContext<{
  result: ReviewActionResult;
  run: (formData: FormData) => void;
} | null>(null);

/**
 * Holds the rows' one outcome, and draws **the hide's land-then-undo toast**
 * once above the lists when given the words for it.
 *
 * The toast used to live inside the row, and a hide is precisely the act that
 * takes that row off the page: the review leaves the Published group, and on a
 * shop with more moderated reviews than fit one page it leaves this *page* — so
 * there was no row left to render the toast, and the Undo that is the whole
 * point of announcing a hide could not be offered at all. The provider is the
 * one thing on the page that outlives every row, so the toast is drawn here. A
 * toast is page furniture anyway — fixed to the bottom of the viewport, not
 * part of any row.
 */
export function ReviewRowProvider({
  children,
  copy,
}: {
  children: React.ReactNode;
  /** The hide's toast words; without them no toast is drawn. */
  copy?: ReviewRowCopy;
}) {
  const [result, run] = useActionState(reviewRowAction, null);
  const undoReviewId = result?.ok && result.effect === "hidden" ? result.undoReviewId : undefined;
  return (
    <ReviewRowContext.Provider value={{ result, run }}>
      {copy && undoReviewId ? (
        /* Undo posts back through the same action, so putting the review back
           lands in that row's own status region rather than anywhere else. */
        <UndoToast
          message={copy.hiddenToast}
          action={run}
          fields={{ reviewId: undoReviewId, publish: "true" }}
          pendingLabel={copy.undoPending}
          undoLabel={copy.undo}
          dismissLabel={copy.dismiss}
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
  copy,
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
   * (null while it waits; loop 5, row 6; issue #4261); null without one.
   */
  crewThanks: { ruling: CrewThanksRuling | null } | null;
  reasons: readonly { value: string; label: string }[];
  copy: ReviewRowCopy;
  /**
   * The disclosure's accessible name, naming the reviewer — twenty rows of
   * "More" is twenty identical links to anybody reading the page by its
   * landmarks. Per-row, so it arrives beside the row rather than in `copy`.
   */
  moreLabel: string;
}) {
  const { result, run: formAction } = useReviewRow();
  const status = statusOf(result, reviewId, copy);
  // Hiding a review, and featuring one, are both rare. Neither is offered at
  // all on a row the shop has already taken down, so such a row draws no
  // disclosure either.
  const hasQuietActs = !isHidden || canStandout || crewThanks !== null;
  // Whether the "⋯" panel shows the hide's reason picker instead of the list.
  // Reset whenever the panel closes, so it always reopens on the list.
  const [hiding, setHiding] = useState(false);

  return (
    <>
      {/* The row's trailing slot, not a bar across the bottom of a card: the
          hairline above the row is the ledger's, and a second rule inside every
          row would be a card drawn in pieces. `ListItemActions` gives this
          slot the same full phone line and inline desktop line as the other
          responsive list surfaces; the disclosure still gets its own width. */}
      <ListItemActions>
        {!isPublished ? (
          <form action={formAction} className="shrink-0">
            <input type="hidden" name="reviewId" value={reviewId} />
            <input type="hidden" name="publish" value="true" />
            {/* Secondary, not primary. A ledger of held reviews is a column of
                rows each offering the same act; a stack of solid buttons down
                it makes the page shout, and the one act that carries the page's
                weight is the group header's "Publish all N". */}
            <SubmitButton pendingLabel={copy.saving} className={REVIEW_SECONDARY_ACTION_CLASS}>
              {isHidden ? copy.republish : copy.publish}
            </SubmitButton>
          </form>
        ) : null}
        {crewThanks && crewThanks.ruling === null ? (
          /* A waiting thanks reaches the crew only through this tap (issue
             #4261), so passing it on stands beside Publish, not in the menu. */
          <ThanksRulingForm reviewId={reviewId} ruling="passed" action={formAction}>
            <SubmitButton pendingLabel={copy.saving} className={REVIEW_SECONDARY_ACTION_CLASS}>
              {copy.passThanks}
            </SubmitButton>
          </ThanksRulingForm>
        ) : null}
        {hasQuietActs ? (
          /* **The rare acts are revealed, not standing.** Hide and the standout
             toggle used to sit on every row: twenty-four links down a page
             whose job is reading what divers wrote, for two acts a shop
             performs a handful of times a month. They live behind the row's
             "⋯" (`RowMenu`), which floats its list beside the button rather
             than opening it inside the row. Publish keeps its own place
             outside: it is the one act a waiting row is on the page for. */
          <RowMenu
            label={moreLabel}
            panelClassName={hiding ? "w-72" : "w-48"}
            onClosed={() => setHiding(false)}
          >
            {(close) =>
              hiding ? (
                /* Hiding states a case, so it cannot be a bare button (ADR
                   20260813-review-moderation-has-a-floor). The reason list
                   takes the menu's place, in the same panel, so the form
                   opens where the reader's eye already is. Available before
                   publication as well: hiding a waiting review records the
                   decision and keeps it out of the public set. */
                <ReviewHideForm
                  reviewId={reviewId}
                  action={formAction}
                  className="p-2"
                  reasons={reasons}
                  reasonLabel={copy.hideReasonLabel}
                  reasonPlaceholder={copy.hideReasonPlaceholder}
                  noteLabel={copy.hideNoteLabel}
                  hideLabel={copy.hideConfirm}
                  savingLabel={copy.saving}
                />
              ) : (
                <>
                  {canStandout ? (
                    <form action={formAction} onSubmit={close}>
                      <input type="hidden" name="intent" value="standout" />
                      <input type="hidden" name="reviewId" value={reviewId} />
                      <input type="hidden" name="standout" value={isStandout ? "false" : "true"} />
                      <SubmitButton pendingLabel={copy.saving} className={MENU_ROW_CLASS}>
                        {isStandout ? copy.removeStandout : copy.markStandout}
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
                      <SubmitButton pendingLabel={copy.saving} className={MENU_ROW_CLASS}>
                        {crewThanks.ruling === "held" ? copy.passThanks : copy.holdThanks}
                      </SubmitButton>
                    </ThanksRulingForm>
                  ) : null}
                  {!isHidden ? (
                    <button
                      type="button"
                      className={MENU_ROW_CLASS}
                      onClick={() => setHiding(true)}
                    >
                      {copy.hide}
                    </button>
                  ) : null}
                </>
              )
            }
          </RowMenu>
        ) : null}
        {/* `basis-full` drops it onto its own line of the wrapping slot, so a
            refusal never squeezes the controls it is about off the row. */}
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
