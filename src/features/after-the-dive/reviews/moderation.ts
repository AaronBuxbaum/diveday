import { and, eq, exists, inArray, isNotNull, isNull, not, or, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  includingRemoved,
  peopleWithRemoved,
  reviewModerationEvents,
  reviewModerationReason,
  shops,
  tripReviews,
} from "@/db/schema/index";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { hiddenReviewExists, waitingWhere } from "./store";

/** The reason codes a hide may state, for narrowing a posted form value. */
export const REVIEW_MODERATION_REASONS = reviewModerationReason.enumValues;

export type ReviewModerationReason = (typeof reviewModerationReason.enumValues)[number];

export type SetReviewPublishedResult =
  | true
  | "not_found"
  | "not_published"
  | "reason_required"
  | "note_required"
  | "note_too_long";

/**
 * Publish or hide one review, shop-scoped, recording the act either way.
 *
 * Hiding clears `publishedAt` so a later re-publish sorts by when it was
 * actually released rather than by a stale first release — a review taken down
 * and restored belongs at the top of the list it rejoins, not buried where it
 * used to be. A review waiting for its first read may be hidden directly; it
 * remains unpublished and the recorded act is what moves it out of the
 * waiting queue.
 *
 * **A hide states a case.** It carries a reason code, and `other` carries the
 * shop's own words; without them nothing is written at all. That is not
 * bureaucracy for its own sake — the same act moves the shop's public average,
 * and the trail is what lets DiveDay tell a curated record from a clean one
 * (ADR 20260813-review-moderation-has-a-floor). Publishing states nothing:
 * releasing a diver's words needs no justification.
 *
 * The update and its event land in one transaction, so the trail can never
 * disagree with the row it describes.
 */
export async function setReviewPublished(
  db: AppDb,
  shopId: string,
  reviewId: string,
  isPublished: boolean,
  moderation: {
    recordedByPersonId: string;
    reason?: ReviewModerationReason | null;
    reasonNote?: string | null;
    now?: Date;
  },
): Promise<SetReviewPublishedResult> {
  if (!isUuid(reviewId)) return "not_found";
  const note = moderation.reason === "other" ? moderation.reasonNote?.trim() || null : null;
  if (!isPublished) {
    if (!moderation.reason) return "reason_required";
    if (moderation.reason === "other" && !note) return "note_required";
    if (note && note.length > 200) return "note_too_long";
  }
  const now = moderation.now ?? nowDate();

  return db.transaction(async (tx) => {
    // The state predicate makes the transition compare-and-swap. A repeated
    // publish/hide or two staffers acting at once cannot append duplicate
    // moderation events or silently re-date a review that already won the
    // race. The live-person predicate also makes erasure terminal for public
    // review publication.
    const hidden = hiddenReviewExists(tx);
    const transitionState = isPublished
      ? eq(tripReviews.isPublished, false)
      : or(eq(tripReviews.isPublished, true), and(eq(tripReviews.isPublished, false), not(hidden)));
    const [updated] = await tx
      .update(tripReviews)
      // Standout is a public-only choice. Hiding removes it, and publishing a
      // previously hidden/unread review starts it as an ordinary published
      // review that staff can mark standout again if they still want to.
      .set({
        isPublished,
        isStandout: false,
        publishedAt: isPublished ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(tripReviews.id, reviewId),
          eq(tripReviews.shopId, shopId),
          transitionState,
          exists(
            tx
              .select({ one: peopleWithRemoved.id })
              .from(includingRemoved(peopleWithRemoved))
              .where(
                and(
                  eq(peopleWithRemoved.id, tripReviews.personId),
                  isNull(peopleWithRemoved.anonymizedAt),
                ),
              ),
          ),
        ),
      )
      .returning({ id: tripReviews.id });
    if (!updated) {
      const [current] = await tx
        .select({
          isPublished: tripReviews.isPublished,
          anonymizedAt: peopleWithRemoved.anonymizedAt,
        })
        .from(tripReviews)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, tripReviews.personId),
        )
        .where(and(eq(tripReviews.id, reviewId), eq(tripReviews.shopId, shopId)))
        .limit(1);
      if (!current || current.anonymizedAt) return "not_found";
      // Publishing is idempotent. Hiding is intentionally not: a second hide
      // is a stale form submission, not a new recorded moderation act.
      return isPublished && current.isPublished ? true : "not_published";
    }

    await tx.insert(reviewModerationEvents).values({
      shopId,
      reviewId,
      action: isPublished ? "published" : "hidden",
      // A publish states no case, so it carries no reason even if one arrived
      // on the form — the column means "why this was taken down".
      reason: isPublished ? null : (moderation.reason ?? null),
      reasonNote: isPublished ? null : note,
      recordedByPersonId: moderation.recordedByPersonId,
      occurredAt: now,
    });
    return true;
  });
}

export type SetReviewStandoutResult = true | "not_found" | "not_published";

/** Mark or unmark a published review for the public curated set. */
export async function setReviewStandout(
  db: AppDb,
  shopId: string,
  reviewId: string,
  isStandout: boolean,
): Promise<SetReviewStandoutResult> {
  if (!isUuid(reviewId)) return "not_found";
  const [updated] = await db
    .update(tripReviews)
    .set({ isStandout, updatedAt: nowDate() })
    .where(
      and(
        eq(tripReviews.id, reviewId),
        eq(tripReviews.shopId, shopId),
        eq(tripReviews.isPublished, true),
        isNotNull(tripReviews.comment),
        exists(
          db
            .select({ one: peopleWithRemoved.id })
            .from(includingRemoved(peopleWithRemoved))
            .where(
              and(
                eq(peopleWithRemoved.id, tripReviews.personId),
                isNull(peopleWithRemoved.anonymizedAt),
              ),
            ),
        ),
      ),
    )
    .returning({ id: tripReviews.id });
  if (updated) return true;
  const [review] = await db
    .select({
      isPublished: tripReviews.isPublished,
      comment: tripReviews.comment,
      anonymizedAt: peopleWithRemoved.anonymizedAt,
    })
    .from(tripReviews)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, tripReviews.personId))
    .where(and(eq(tripReviews.id, reviewId), eq(tripReviews.shopId, shopId)))
    .limit(1);
  return review && !review.anonymizedAt && review.isPublished ? "not_published" : "not_found";
}

/**
 * The most reviews one "Publish selected" may release. A moderation page shows
 * a bounded page of reviews, so a submission carrying more ids than this did
 * not come from the page — the excess is dropped rather than trusted.
 */
export const MAX_BULK_PUBLISH = 100;

/**
 * Publish several reviews at once — the moderation queue's "tick a few, then
 * publish". Shop-scoped and publish-only by design: releasing is additive and
 * safely repeated, while *hiding* takes a shop's own words off its public page
 * and stays a deliberate, per-review act with its own undo.
 *
 * `publishedAt` is set only where it is still null, so re-publishing a review
 * that is already live never re-dates it and never reorders the public list.
 * Returns how many rows actually changed, which is what lets the caller tell
 * "published four" from "that selection matched nothing here".
 *
 * Each release appends to the same trail the single toggle writes, in the same
 * transaction — a review released here may be one a shop took down earlier, and
 * a trail that recorded the hide but not the restore would read as a shop still
 * suppressing something it had put back
 * (ADR 20260813-review-moderation-has-a-floor).
 */
export async function setReviewsPublished(
  db: AppDb,
  shopId: string,
  reviewIds: readonly string[],
  recordedByPersonId: string,
): Promise<number> {
  // Ids arrive from a submitted form, so anything not shaped like a uuid is
  // dropped here rather than handed to Postgres, where it is a type error and
  // a 500 rather than the "nothing matched" this returns.
  const ids = [...new Set(reviewIds)].filter((id) => isUuid(id)).slice(0, MAX_BULK_PUBLISH);
  if (ids.length === 0) return 0;
  const now = nowDate();
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(tripReviews)
      .set({
        isPublished: true,
        isStandout: false,
        publishedAt: sql`coalesce(${tripReviews.publishedAt}, ${now})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(tripReviews.shopId, shopId),
          inArray(tripReviews.id, ids),
          eq(tripReviews.isPublished, false),
          exists(
            tx
              .select({ one: peopleWithRemoved.id })
              .from(includingRemoved(peopleWithRemoved))
              .where(
                and(
                  eq(peopleWithRemoved.id, tripReviews.personId),
                  isNull(peopleWithRemoved.anonymizedAt),
                ),
              ),
          ),
        ),
      )
      .returning({ id: tripReviews.id });
    if (updated.length > 0) {
      await tx.insert(reviewModerationEvents).values(
        updated.map((row) => ({
          shopId,
          reviewId: row.id,
          action: "published" as const,
          recordedByPersonId,
          occurredAt: now,
        })),
      );
    }
    return updated.length;
  });
}

/** What is waiting on staff, and — when it is a single review — which one. */
export type ReviewsAwaitingModeration = {
  /** How many reviews are waiting on staff. */
  count: number;
  /**
   * The waiting review's id when there is exactly one, so Today's row can point
   * at it (`/shop/<slug>/reviews#review-<id>`). Null at every other count: with
   * several pending there is no "the" review to link to.
   */
  onlyId: string | null;
};

/**
 * What is waiting on staff: the count Today's row words itself with, plus the
 * one review's id when the count is exactly 1. Both come off the same aggregate
 * so the deep link costs no second query.
 *
 * Nothing waits for a shop that switched reviews off (ADR
 * 20261005-optional-shop-features): the queue it would open is gone with the
 * Reviews tab, so Today never asks for it.
 */
export async function readReviewsAwaitingModeration(
  db: DbExecutor,
  shopId: string,
): Promise<ReviewsAwaitingModeration> {
  const hidden = hiddenReviewExists(db);
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      // Any one waiting id — only meaningful at a count of 1, which is the only
      // count it survives below. Cast to text so the aggregate does not depend
      // on min()/max() over uuid, which Postgres only grew in 16.
      anyId: sql<string | null>`min(${tripReviews.id}::text)`,
    })
    .from(tripReviews)
    .innerJoin(shops, eq(shops.id, tripReviews.shopId))
    .where(
      and(
        eq(tripReviews.shopId, shopId),
        eq(shops.reviewsEnabled, true),
        waitingWhere(hidden, true),
      ),
    );
  const count = row?.count ?? 0;
  return { count, onlyId: count === 1 ? (row?.anyId ?? null) : null };
}
