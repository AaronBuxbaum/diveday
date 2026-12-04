"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canPersonReadPrivateRecapPulse, canPersonReplyToReviews } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { ruleCrewThanks } from "@/features/after-the-dive/crew-thanks";
import { markRecapPulseAddressed } from "@/features/after-the-dive/recap";
import { deleteReviewReply, writeReviewReply } from "@/features/after-the-dive/review-replies";
import {
  REVIEW_MODERATION_REASONS,
  type ReviewModerationReason,
  setReviewPublished,
  setReviewStandout,
  setReviewsPublished,
} from "@/features/after-the-dive/reviews";
import { parseForm } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { CREW_THANKS_RULINGS } from "@/lib/after-the-dive/reviews";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { isUuid } from "@/lib/platform/uuid";
import { publicReviewsPath, publicSchedulePath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";

/* -------------------------------------------------------------------------- *
 * The moderation queue's mutations, answered **in place**.
 *
 * Every one of these used to end in `revalidateAndRedirect(reviews, noticeUrl(…))`,
 * so publishing one review was a navigation: the whole list re-fetched, the
 * page landed back at scroll top with a `?notice=` on the URL, and the row a
 * staffer had just acted on was somewhere below the fold. On a weekend's worth
 * of held reviews that is one full-page bounce per tap, and the thing you were
 * reading moves every time.
 *
 * The shape is the one the boat manifest already uses (`rollCallAction` in
 * trips/[id]/manifest/actions.ts): `revalidatePath` so the write is visible,
 * then **return** the outcome instead of redirecting, and let a `useActionState`
 * control settle the row it belongs to. Nothing about the writes themselves
 * changed — the shop still comes from the session and is re-checked inside
 * every query, so a form replayed against another shop's review id still
 * changes nothing.
 * -------------------------------------------------------------------------- */

/**
 * One review's controls, as posted. Every field but the id is optional, and a
 * reason or note the form did not send reads as absent (issue #2233).
 */
const reviewRowForm = z.object({
  reviewId: z.string().default(""),
  intent: z.string().optional(),
  standout: z.string().optional(),
  publish: z.string().optional(),
  ruling: z.enum(CREW_THANKS_RULINGS).optional(),
  reason: z.string().optional(),
  reasonNote: z.string().default(""),
});

const pulseForm = z.object({ pulseId: z.string().default("") });

/** What a tap on one review's controls did. `null` is "nothing yet". */
export type ReviewActionResult =
  | {
      ok: true;
      /**
       * Which review this outcome is about. The state lives above the list now
       * (`ReviewRowProvider`), so the row that reports it has to recognise its
       * own result rather than assume every result is hers.
       */
      reviewId: string;
      effect:
        | "published"
        | "hidden"
        | "standout"
        | "standout-removed"
        | "thanks-held"
        | "thanks-passed";
      /** Set on a hide: the review the land-then-undo toast offers to put back. */
      undoReviewId?: string;
    }
  | {
      ok: false;
      reviewId: string;
      reason: "reason-required" | "note-required" | "note-too-long" | "error";
    }
  | null;

/** What a "Publish all" pass did. `null` is "nothing yet". */
export type BulkPublishResult = { ok: true; published: number } | { ok: false } | null;

/**
 * One review's controls, behind one action.
 *
 * Publish, hide and standout are **one** action rather than three because the
 * control that reports an outcome has to survive that outcome. Publishing a
 * waiting review re-renders the row as published, which unmounts the Publish
 * button and mounts the standout toggle — so a per-button `useActionState`
 * would take its own confirmation down with it at the exact moment it had
 * something to say. That is the bug the bulk control's status row already
 * exists to prevent, one scale down: one action, one state, one status region
 * that outlives every button in the row.
 *
 * The same reasoning went one scale further on 2026-08-28, because the page
 * renders three independent `<ul>`s and every one of these acts moves a review
 * between them — which unmounts the whole row, status region included. The
 * state lives above the lists in `ReviewRowProvider` now, and every result
 * names its `reviewId` so a row can tell its own outcome from its neighbour's.
 */
export async function reviewRowAction(
  _prev: ReviewActionResult,
  formData: FormData,
): Promise<ReviewActionResult> {
  const session = await requireStaffSession();
  // `shopPath`, not a template: the slug rides in on the session but is still
  // an ordinary string being spliced into a path, and every segment it builds
  // is escaped (src/lib/platform/staff-notices.ts).
  const reviews = shopPath(session.user.shopSlug, "reviews");
  const parsed = parseForm(reviewRowForm, formData);
  if (!parsed.ok) return { ok: false, reviewId: "", reason: "error" };
  const form = parsed.data;
  const { reviewId } = form;
  if (!isUuid(reviewId)) return { ok: false, reviewId, reason: "error" };

  if (form.intent === "standout") {
    const standout = form.standout === "true";
    const outcome = await setReviewStandout(await getDb(), session.user.shopId, reviewId, standout);
    if (outcome !== true) return { ok: false, reviewId, reason: "error" };
    revalidatePath(reviews);
    return { ok: true, reviewId, effect: standout ? "standout" : "standout-removed" };
  }

  if (form.intent === "crew-thanks") {
    // Pass the thanks a diver left a crew member on to them, or keep it back
    // (loop 5, row 6; issue #4261). Nothing reaches the crew until passed.
    // Owner or manager only, matching who may reply to reviews and read the thanks.
    if (
      !(await canPersonReplyToReviews(await getDb(), session.user.shopId, session.user.personId))
    ) {
      return { ok: false, reviewId, reason: "error" };
    }
    if (!form.ruling) return { ok: false, reviewId, reason: "error" };
    const outcome = await ruleCrewThanks(
      await getDb(),
      session.user.shopId,
      reviewId,
      form.ruling,
      session.user.personId,
      nowDate(),
    );
    if (outcome !== true) return { ok: false, reviewId, reason: "error" };
    revalidatePath(reviews);
    // The crew member's Today carries the line, so it is that page that changes.
    revalidatePath(shopPath(session.user.shopSlug));
    return { ok: true, reviewId, effect: form.ruling === "held" ? "thanks-held" : "thanks-passed" };
  }

  /*
   * **A hide states a reason**, chosen from the short list in
   * `review_moderation_reason` (ADR 20260813-review-moderation-has-a-floor),
   * and `other` states it in the shop's own words. The reason is recorded with
   * the act; it is refused here rather than defaulted, because a default reason
   * is a sentence DiveDay would be putting in the shop's mouth.
   *
   * Hiding still needs no confirm dialog: publishing the same review again is a
   * full undo. A successful hide names the review in its result, and the row
   * renders a land-then-undo `<UndoToast>` whose Undo posts straight back to
   * this action (docs/design/principles.md #7).
   */
  const publish = form.publish === "true";
  const outcome = await setReviewPublished(await getDb(), session.user.shopId, reviewId, publish, {
    recordedByPersonId: session.user.personId,
    reason: parseReviewModerationReason(form.reason),
    reasonNote: form.reasonNote,
  });
  if (outcome === "reason_required") return { ok: false, reviewId, reason: "reason-required" };
  if (outcome === "note_required") return { ok: false, reviewId, reason: "note-required" };
  if (outcome === "note_too_long") return { ok: false, reviewId, reason: "note-too-long" };
  if (outcome !== true) return { ok: false, reviewId, reason: "error" };

  revalidatePath(reviews);
  return publish
    ? { ok: true, reviewId, effect: "published" }
    : { ok: true, reviewId, effect: "hidden", undoReviewId: reviewId };
}

/** A posted value narrowed to a real reason code, or null — never a coerced one. */
function parseReviewModerationReason(value: string | undefined): ReviewModerationReason | null {
  const candidate = value ?? "";
  return REVIEW_MODERATION_REASONS.includes(candidate as ReviewModerationReason)
    ? (candidate as ReviewModerationReason)
    : null;
}

/**
 * Release every review in the waiting group in one go — the queue's answer to a
 * weekend that left eight reviews waiting and only a per-row button to clear
 * them with.
 *
 * Publish-only, deliberately: the same shop-scoping as the row action above
 * (`setReviewsPublished` re-checks the session's shop, so ids belonging to
 * another shop change nothing and come back as a refusal), but no bulk *hide*.
 * Taking words down is the destructive direction and keeps its per-review undo.
 *
 * One refusal, not two. The ids arrive as hidden fields on the group header's
 * own form, so "nothing was selected" stopped being a thing a person can do
 * when the tick boxes retired (ADR 20260827-people-not-lists); an empty or
 * already-published post is a stale page replaying itself, and "that could not
 * be updated" is the honest answer to both.
 */
export async function publishReviewsAction(
  _prev: BulkPublishResult,
  formData: FormData,
): Promise<BulkPublishResult> {
  const session = await requireStaffSession();
  const reviews = shopPath(session.user.shopSlug, "reviews");
  const reviewIds = formData
    .getAll("reviewIds")
    .map((value) => String(value))
    .filter(Boolean);
  if (reviewIds.length === 0) return { ok: false };

  const published = await setReviewsPublished(
    await getDb(),
    session.user.shopId,
    reviewIds,
    session.user.personId,
  );
  if (published === 0) return { ok: false };
  revalidatePath(reviews);
  return { ok: true, published };
}

/**
 * **A staffer says one private pulse is dealt with** (D40, issue #1200).
 *
 * The one act on this page that still redirects, and deliberately. Every other
 * control here settles in place because it moves a row between three long
 * lists a staffer is working down, and a bounce to the top of that queue costs
 * them their place. The pulse panel is different in both halves: it sits above
 * everything, and marking the last open item clears the whole block away — so
 * without a sentence the page simply goes quiet on somebody who just acted on
 * a person's complaint. The redirect lands where the panel was.
 *
 * Shop comes from the session and is re-checked inside `markRecapPulseAddressed`,
 * so a form replayed against another shop's pulse id changes nothing (CR-007).
 *
 * **Owner/manager only** (issue #1410). A pulse is private diver-authored
 * content; acting on one is part of reading it, so it takes the same gate the
 * panel does — `canReadPrivateRecapPulse`, whose own doc says why it is the
 * pulse's predicate and not the reports gate this used to borrow
 * (src/lib/accounts/authz.ts).
 *
 * Checked here and not only on the page: a hidden control is not a gate, and a
 * hand-made POST reaches this action all the same (ADR-0006).
 * `markRecapPulseAddressed` has no gate of its own and writes whatever it is
 * handed, so this is the only thing between a captain and somebody's complaint.
 */
export async function markPulseAddressedAction(formData: FormData) {
  const session = await requireStaffSession();
  const reviews = shopPath(session.user.shopSlug, "reviews");
  const db = await getDb();
  if (!(await canPersonReadPrivateRecapPulse(db, session.user.shopId, session.user.personId))) {
    redirect(noticeUrl(reviews, "pulse-not-authorized"));
  }
  const parsed = parseForm(pulseForm, formData);
  if (!parsed.ok) redirect(noticeUrl(reviews, "error"));
  const { pulseId } = parsed.data;
  const marked = await markRecapPulseAddressed(
    db,
    session.user.shopId,
    pulseId,
    session.user.personId,
  );
  // `noticeUrl`, never a hand-built string: it escapes the value and normalises
  // the code to kebab (src/lib/platform/staff-notices.ts).
  if (!marked) redirect(noticeUrl(reviews, "error"));
  revalidateAndRedirect(reviews, noticeUrl(reviews, "pulse-addressed"));
}

const replyForm = z.object({
  reviewId: z.string().default(""),
  intent: z.enum(["save", "delete"]).default("save"),
  body: z.string().default(""),
});

/** What a reply form did. `null` is "nothing yet". */
export type ReviewReplyResult =
  | { ok: true; reviewId: string; effect: "replied" | "edited" | "deleted" }
  | {
      ok: false;
      reviewId: string;
      reason: "not-authorized" | "empty" | "too-long" | "not-answerable" | "error";
    }
  | null;

/**
 * **Write, change or delete the shop's public reply under a review** (batch 4,
 * K2). Settles in place like the row's other acts.
 *
 * Owner/manager only, checked here against live roles: a hidden form is not a
 * gate, and a hand-made POST reaches this action all the same (ADR-0006). The
 * shop comes from the session and is re-checked inside every write.
 */
export async function reviewReplyAction(
  _prev: ReviewReplyResult,
  formData: FormData,
): Promise<ReviewReplyResult> {
  const session = await requireStaffSession();
  const parsed = parseForm(replyForm, formData);
  if (!parsed.ok) return { ok: false, reviewId: "", reason: "error" };
  const { reviewId, intent, body } = parsed.data;
  if (!isUuid(reviewId)) return { ok: false, reviewId, reason: "error" };
  const db = await getDb();
  const { shopId, personId } = session.user;
  if (!(await canPersonReplyToReviews(db, shopId, personId))) {
    return { ok: false, reviewId, reason: "not-authorized" };
  }

  if (intent === "delete") {
    const deleted = await deleteReviewReply(db, { shopId, reviewId, personId });
    if (!deleted) return { ok: false, reviewId, reason: "error" };
  } else {
    const written = await writeReviewReply(db, { shopId, reviewId, personId, body });
    if (!written.ok) {
      const reason =
        written.reason === "too_long"
          ? "too-long"
          : written.reason === "not_answerable"
            ? "not-answerable"
            : written.reason === "empty"
              ? "empty"
              : "error";
      return { ok: false, reviewId, reason };
    }
    revalidateReviewSurfaces(session.user.shopSlug);
    return { ok: true, reviewId, effect: written.effect };
  }
  revalidateReviewSurfaces(session.user.shopSlug);
  return { ok: true, reviewId, effect: "deleted" };
}

/** The staff queue, and the public pages the reply renders on. */
function revalidateReviewSurfaces(shopSlug: string) {
  revalidatePath(shopPath(shopSlug, "reviews"));
  revalidatePath(publicSchedulePath(shopSlug));
  revalidatePath(publicReviewsPath(shopSlug));
}
