import { and, count, eq, exists, inArray, isNotNull, isNull, not, or, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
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
 * Hiding clears `publishedAt`, so a restored review sorts by its new release. A
 * hide must state a reason (ADR 20260813-review-moderation-has-a-floor).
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
    // Compare-and-swap, so a repeat or a race appends no duplicate event. The
    // live-person predicate keeps an erased diver's review unpublishable.
    const hidden = hiddenReviewExists(tx);
    const transitionState = isPublished
      ? eq(tripReviews.isPublished, false)
      : or(eq(tripReviews.isPublished, true), and(eq(tripReviews.isPublished, false), not(hidden)));
    const [updated] = await tx
      .update(tripReviews)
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
      reason: isPublished ? null : (moderation.reason ?? null),
      reasonNote: isPublished ? null : note,
      recordedByPersonId: moderation.recordedByPersonId,
      occurredAt: now,
    });
    return true;
  });
}

export type SetReviewStandoutResult = true | "not_found" | "not_published";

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

/** More ids than a page shows did not come from the page: the excess is dropped. */
export const MAX_BULK_PUBLISH = 100;

/**
 * Publish-only: hiding stays a per-review act. Each release appends to the
 * moderation trail, or a restored review would still read as suppressed.
 */
export async function setReviewsPublished(
  db: AppDb,
  shopId: string,
  reviewIds: readonly string[],
  recordedByPersonId: string,
): Promise<number> {
  // A non-uuid would be a Postgres type error (a 500), not "nothing matched".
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

export type ReviewsAwaitingModeration = {
  count: number;
  /** Set only when exactly one review waits, so Today's row can link to it. */
  onlyId: string | null;
};

/** Nothing waits for a shop that switched reviews off (ADR 20261005-optional-shop-features). */
export async function readReviewsAwaitingModeration(
  db: DbExecutor,
  shopId: string,
): Promise<ReviewsAwaitingModeration> {
  const hidden = hiddenReviewExists(db);
  const [row] = await db
    .select({
      count: count(),
      // Cast to text: min() over uuid needs Postgres 16.
      anyId: sql`min(${tripReviews.id}::text)`.mapWith(asText).nullable(),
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
  const waiting = row?.count ?? 0;
  return { count: waiting, onlyId: waiting === 1 ? (row?.anyId ?? null) : null };
}
