"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canPersonReadPrivateRecapPulse, canPersonReplyToReviews } from "@/db/accounts/authz";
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
import { defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { CREW_THANKS_RULINGS } from "@/lib/after-the-dive/reviews";
import { shopPath } from "@/lib/platform/staff-notices";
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

/** One review's controls, as posted. */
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
      /** Which review this outcome is about. */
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

/** One review's controls, behind one action. */
export const reviewRowAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<ReviewActionResult> => {
    const session = ctx.session;
    // `shopPath`, not a template: the slug rides in on the session but is still
    // an ordinary string being spliced into a path, and every segment it builds
    // is escaped (src/lib/platform/staff-notices.ts).
    const reviews = shopPath(session.user.shopSlug, "reviews");
    const parsed = parseForm(reviewRowForm, ctx.form);
    if (!parsed.ok) return { ok: false, reviewId: "", reason: "error" };
    const form = parsed.data;
    const { reviewId } = form;
    if (!isUuid(reviewId)) return { ok: false, reviewId, reason: "error" };

    if (form.intent === "standout") {
      const standout = form.standout === "true";
      const outcome = await setReviewStandout(ctx.db, session.user.shopId, reviewId, standout);
      if (outcome !== true) return { ok: false, reviewId, reason: "error" };
      ctx.revalidate(reviews);
      return { ok: true, reviewId, effect: standout ? "standout" : "standout-removed" };
    }

    if (form.intent === "crew-thanks") {
      // Pass the thanks a diver left a crew member on to them, or keep it back.
      if (!(await canPersonReplyToReviews(ctx.db, session.user.shopId, session.user.personId))) {
        return { ok: false, reviewId, reason: "error" };
      }
      if (!form.ruling) return { ok: false, reviewId, reason: "error" };
      const outcome = await ruleCrewThanks(
        ctx.db,
        session.user.shopId,
        reviewId,
        form.ruling,
        session.user.personId,
        nowDate(),
      );
      if (outcome !== true) return { ok: false, reviewId, reason: "error" };
      ctx.revalidate(reviews);
      // The crew member's Today carries the line, so it is that page that changes.
      ctx.revalidate(shopPath(session.user.shopSlug));
      return {
        ok: true,
        reviewId,
        effect: form.ruling === "held" ? "thanks-held" : "thanks-passed",
      };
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
    const outcome = await setReviewPublished(ctx.db, session.user.shopId, reviewId, publish, {
      recordedByPersonId: session.user.personId,
      reason: parseReviewModerationReason(form.reason),
      reasonNote: form.reasonNote,
    });
    if (outcome === "reason_required") return { ok: false, reviewId, reason: "reason-required" };
    if (outcome === "note_required") return { ok: false, reviewId, reason: "note-required" };
    if (outcome === "note_too_long") return { ok: false, reviewId, reason: "note-too-long" };
    if (outcome !== true) return { ok: false, reviewId, reason: "error" };

    ctx.revalidate(reviews);
    return publish
      ? { ok: true, reviewId, effect: "published" }
      : { ok: true, reviewId, effect: "hidden", undoReviewId: reviewId };
  },
});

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
export const publishReviewsAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<BulkPublishResult> => {
    const session = ctx.session;
    const reviews = shopPath(session.user.shopSlug, "reviews");
    const reviewIds = ctx.form
      .getAll("reviewIds")
      .map((value) => String(value))
      .filter(Boolean);
    if (reviewIds.length === 0) return { ok: false };

    const published = await setReviewsPublished(
      ctx.db,
      session.user.shopId,
      reviewIds,
      session.user.personId,
    );
    if (published === 0) return { ok: false };
    ctx.revalidate(reviews);
    return { ok: true, published };
  },
});

/**
 * **A staffer says one private pulse is dealt with**. The one act on this page that still
 * redirects, and deliberately.
 */
export const markPulseAddressedAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const session = ctx.session;
    const reviews = shopPath(session.user.shopSlug, "reviews");
    const db = ctx.db;
    if (!(await canPersonReadPrivateRecapPulse(db, session.user.shopId, session.user.personId))) {
      return land(reviews, "pulse-not-authorized");
    }
    const parsed = parseForm(pulseForm, ctx.form);
    if (!parsed.ok) return land(reviews, "error");
    const { pulseId } = parsed.data;
    const marked = await markRecapPulseAddressed(
      db,
      session.user.shopId,
      pulseId,
      session.user.personId,
    );
    // `noticeUrl`, never a hand-built string: it escapes the value and normalises
    // the code to kebab (src/lib/platform/staff-notices.ts).
    if (!marked) return land(reviews, "error");
    return land(reviews, "pulse-addressed");
  },
});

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

/** **Write, change or delete the shop's public reply under a review** (batch 4, K2). */
export const reviewReplyAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<ReviewReplyResult> => {
    const session = ctx.session;
    const parsed = parseForm(replyForm, ctx.form);
    if (!parsed.ok) return { ok: false, reviewId: "", reason: "error" };
    const { reviewId, intent, body } = parsed.data;
    if (!isUuid(reviewId)) return { ok: false, reviewId, reason: "error" };
    const db = ctx.db;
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
  },
});

/** The staff queue, and the public pages the reply renders on. */
function revalidateReviewSurfaces(shopSlug: string) {
  revalidatePath(shopPath(shopSlug, "reviews"));
  revalidatePath(publicSchedulePath(shopSlug));
  revalidatePath(publicReviewsPath(shopSlug));
}
