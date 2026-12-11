import type { PublicReview } from "@/lib/after-the-dive/public-review";

export type { PublicReview } from "@/lib/after-the-dive/public-review";

import {
  and,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  not,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  reviewModerationEvents,
  reviewModerationReason,
  reviewReplies,
  shops,
  tripAssignments,
  tripDives,
  tripReviews,
  tripsWithDeleted,
} from "@/db/schema/index";
import { crewThanksChoice, isCrewThanksChoice } from "@/features/after-the-dive/crew-thanks-choice";
import {
  type CrewThanksRuling,
  EMPTY_REVIEW_AGGREGATE,
  normalizeCrewThanks,
  normalizeReviewComment,
  publishesImmediately,
  type ReviewAggregate,
  reviewAggregate,
  reviewerDisplayName,
} from "@/lib/after-the-dive/reviews";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

/**
 * Reviews from divers who provably dived. The write path is a booking's own
 * signed recap link, so shop, trip, and person are always derived from the
 * booking row here — never accepted from the caller — and a booking that never
 * sailed (cancelled or no-show) can't leave one at all
 * (docs ADR 20260729-verified-diver-reviews).
 */

export type SubmitReviewResult =
  | { ok: true; published: boolean; updated: boolean }
  | { ok: false; reason: "not_found" | "did_not_dive" | "reviews_off" };

/**
 * Record (or revise) one diver's review of their trip. The unique index on
 * `booking_id` makes this an upsert rather than an insert, so a double-submit
 * or a bookmarked form replayed weeks later revises the same row instead of
 * stacking duplicates onto the shop's average.
 *
 * Re-editing an already-published review with new words sends it back for
 * moderation — otherwise "publish once, edit freely" would be a way to get
 * unread text onto a shop's public page.
 */
export async function submitTripReview(
  db: AppDb,
  input: {
    bookingId: string;
    rating: number;
    comment?: string | null;
    /**
     * The thanks to one of the departure's crew:
     * who, picked with one tap, and an optional line. No choice takes an
     * earlier thanks back. `choice` is the menu's
     * `crewThanksChoice` (src/features/after-the-dive/crew-thanks-choice.ts), never a person id;
     * a choice that matches nobody on this departure's crew is
     * dropped, whatever the form said.
     */
    crewThanks?: { choice: string; text: string | null } | null;
  },
): Promise<SubmitReviewResult> {
  if (!isUuid(input.bookingId)) return { ok: false, reason: "not_found" };
  const comment = normalizeReviewComment(input.comment);
  const thanksText = normalizeCrewThanks(input.crewThanks?.text);
  const thanksChoice = input.crewThanks?.choice ?? "";
  const publish = publishesImmediately(comment);
  const submittedAt = nowDate();

  return db.transaction(async (tx) => {
    const [booking] = await tx
      .select({
        shopId: bookings.shopId,
        tripId: bookings.tripId,
        personId: bookings.personId,
        status: bookings.status,
        reviewsEnabled: shops.reviewsEnabled,
      })
      .from(bookings)
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .where(eq(bookings.id, input.bookingId))
      .limit(1);
    if (!booking) return { ok: false, reason: "not_found" };
    // A shop that switched reviews off takes none, whatever an old recap page
    // or a replayed post still offers (ADR 20261005-optional-shop-features).
    if (!booking.reviewsEnabled) return { ok: false, reason: "reviews_off" };
    // Same fail-closed treatment the rest of the recap surface gives these two:
    // neither was on the boat, so neither has a dive to rate.
    if (booking.status === "cancelled" || booking.status === "no_show") {
      return { ok: false, reason: "did_not_dive" };
    }

    const [existing] = await tx
      .select({
        id: tripReviews.id,
        updatedAt: tripReviews.updatedAt,
        crewThanks: tripReviews.crewThanks,
        crewThanksPersonId: tripReviews.crewThanksPersonId,
        crewThanksRuling: tripReviews.crewThanksRuling,
        crewThanksRuledAt: tripReviews.crewThanksRuledAt,
        crewThanksRuledByPersonId: tripReviews.crewThanksRuledByPersonId,
      })
      .from(tripReviews)
      .where(eq(tripReviews.bookingId, input.bookingId))
      .limit(1);

    // The thanks is for someone who worked this departure; anyone else is no thanks.
    let thanks: { personId: string; text: string | null } | null = null;
    if (isCrewThanksChoice(thanksChoice)) {
      const crew = await tx
        .select({ id: tripAssignments.personId })
        .from(tripAssignments)
        .innerJoin(people, eq(people.id, tripAssignments.personId))
        .where(and(eq(tripAssignments.tripId, booking.tripId), eq(people.shopId, booking.shopId)));
      const chosen = crew.find((row) => crewThanksChoice(booking.tripId, row.id) === thanksChoice);
      if (chosen) thanks = { personId: chosen.id, text: thanksText };
    }
    // Staff's ruling holds only for the thanks they read: a new person or new
    // words go back to waiting, so nothing unread ever reaches the crew.
    const sameThanks =
      thanks !== null &&
      existing?.crewThanksPersonId === thanks.personId &&
      (existing?.crewThanks ?? null) === thanks.text;

    // `updated_at` is the revision boundary used to distinguish an old hide
    // from the diver's new unread version. Keep it strictly monotonic even
    // when the app clock is frozen in tests or two writes share a millisecond.
    const [lastModeration] = existing
      ? await tx
          .select({ occurredAt: max(reviewModerationEvents.occurredAt) })
          .from(reviewModerationEvents)
          .where(
            and(
              eq(reviewModerationEvents.shopId, booking.shopId),
              eq(reviewModerationEvents.reviewId, existing.id),
            ),
          )
      : [];
    const priorRevisionAt = [existing?.updatedAt, lastModeration?.occurredAt]
      .filter((value): value is Date => Boolean(value))
      .sort((a, b) => b.getTime() - a.getTime())[0];
    const now =
      priorRevisionAt && priorRevisionAt.getTime() >= submittedAt.getTime()
        ? new Date(priorRevisionAt.getTime() + 1)
        : submittedAt;

    const values = {
      shopId: booking.shopId,
      bookingId: input.bookingId,
      tripId: booking.tripId,
      personId: booking.personId,
      rating: input.rating,
      comment,
      isPublished: publish,
      publishedAt: publish ? now : null,
      crewThanksPersonId: thanks?.personId ?? null,
      crewThanks: thanks?.text ?? null,
      crewThanksRuling: sameThanks ? (existing?.crewThanksRuling ?? null) : null,
      crewThanksRuledAt: sameThanks ? (existing?.crewThanksRuledAt ?? null) : null,
      crewThanksRuledByPersonId: sameThanks ? (existing?.crewThanksRuledByPersonId ?? null) : null,
      updatedAt: now,
    };

    // The read above is only for the user-facing `updated` flag. The write is
    // an actual database upsert so two recap submits racing on the unique
    // booking index converge on one review instead of one of them surfacing a
    // unique-constraint error.
    await tx
      .insert(tripReviews)
      .values(values)
      .onConflictDoUpdate({
        target: tripReviews.bookingId,
        set: { ...values, isStandout: false },
      });
    return { ok: true, published: publish, updated: Boolean(existing) };
  });
}

export type OwnReview = {
  rating: number;
  comment: string | null;
  isPublished: boolean;
  /** The thanks the diver left a crew member, so the form opens on it. */
  crewThanks: string | null;
  /** The menu value naming who it is for (`crewThanksChoice`), never their person id. */
  crewThanksChoice: string | null;
};

/** The diver's own review of this booking, so the recap form opens on what they already said. */
export async function getReviewForBooking(
  db: DbExecutor,
  bookingId: string,
): Promise<OwnReview | null> {
  const [row] = await db
    .select({
      rating: tripReviews.rating,
      comment: tripReviews.comment,
      isPublished: tripReviews.isPublished,
      crewThanks: tripReviews.crewThanks,
      crewThanksPersonId: tripReviews.crewThanksPersonId,
      tripId: tripReviews.tripId,
    })
    .from(tripReviews)
    .where(eq(tripReviews.bookingId, bookingId))
    .limit(1);
  if (!row) return null;
  return {
    rating: row.rating,
    comment: row.comment,
    isPublished: row.isPublished,
    crewThanks: row.crewThanks,
    crewThanksChoice: row.crewThanksPersonId
      ? crewThanksChoice(row.tripId, row.crewThanksPersonId)
      : null,
  };
}

/**
 * The shop's published rating, counted in the database. Published rows only —
 * the same set the public archive renders, so the number and the reviews under
 * it can never describe different things. Pass `since` to scope it to reviews
 * published on or after an instant (the moderation page's "this month" line);
 * omitted, it is the shop's all-time rating.
 */
export async function getShopReviewAggregate(
  db: DbExecutor,
  shopId: string,
  options: { since?: Date } = {},
): Promise<ReviewAggregate> {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      sum: sql<number>`coalesce(sum(${tripReviews.rating}), 0)::int`,
    })
    .from(tripReviews)
    .where(
      and(
        publishedReviewScope(shopId),
        options.since ? gte(tripReviews.publishedAt, options.since) : undefined,
      ),
    );
  const suppressedCount = await countSuppressedReviews(db, shopId);
  return row
    ? reviewAggregate(row.count, row.sum, suppressedCount)
    : { ...EMPTY_REVIEW_AGGREGATE, suppressedCount };
}

/**
 * How many of this shop's reviews are currently down by its own hand.
 *
 * Currently-unpublished **and** carrying a current recorded `hidden` act —
 * both halves matter. A review awaiting release has never been hidden, so it
 * is not counted; a review that was hidden and later republished is back in
 * the average, so it is not counted either. What is left is exactly the set a
 * shop chose to remove, which is what decides whether DiveDay still vouches
 * for its average (ADR 20260813-review-moderation-has-a-floor).
 *
 * Not scoped by `since`: the moderation page's "this month" line is about
 * volume, and a shop's suppression share is a fact about its whole record.
 */
async function countSuppressedReviews(db: DbExecutor, shopId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tripReviews)
    .where(
      and(
        eq(tripReviews.shopId, shopId),
        eq(tripReviews.isPublished, false),
        hiddenReviewExists(db),
      ),
    );
  return row?.count ?? 0;
}

/**
 * The live reply under a review, as a join condition: one row at most, by the
 * partial unique index `review_replies_review_live_unique`.
 */
function liveReplyJoin() {
  return and(
    eq(reviewReplies.reviewId, tripReviews.id),
    eq(reviewReplies.shopId, tripReviews.shopId),
    isNull(reviewReplies.deletedAt),
  );
}

/** How many reviews the schedule shows at once — a curated 2x2 on wide screens. */
const PUBLIC_REVIEW_PAGE_SIZE = PAGE_SIZE.preview;

/** The full archive is still bounded, but useful enough to browse one page at a time. */
export const PUBLIC_REVIEW_ARCHIVE_PAGE_SIZE = PAGE_SIZE.list;

/** Every review the shop has released, including a rating with no comment. */
function publishedReviewScope(shopId: string) {
  return and(
    eq(tripReviews.shopId, shopId),
    eq(tripReviews.isPublished, true),
    isNotNull(tripReviews.publishedAt),
  );
}

/** The schedule preview stays editorial: an empty card says nothing. */
function publicWrittenReviewScope(shopId: string) {
  return and(publishedReviewScope(shopId), isNotNull(tripReviews.comment));
}

/**
 * A current recorded hide distinguishes a suppressed unpublished review from
 * one awaiting a read. A prior hide is deliberately ignored after the diver
 * revises the review, because that new revision starts in Unread again.
 */
function hiddenReviewExists(db: DbExecutor) {
  return exists(
    db
      .select({ one: reviewModerationEvents.id })
      .from(reviewModerationEvents)
      .where(
        and(
          eq(reviewModerationEvents.shopId, tripReviews.shopId),
          eq(reviewModerationEvents.reviewId, tripReviews.id),
          eq(reviewModerationEvents.action, "hidden"),
          gte(reviewModerationEvents.occurredAt, tripReviews.updatedAt),
        ),
      ),
  );
}

/** Newest review days first; on a shared day, the higher rating leads. */
function publicReviewOrder() {
  return [
    desc(sql`date_trunc('day', ${tripsWithDeleted.startsAt} at time zone ${shops.timezone})`),
    desc(tripReviews.rating),
    desc(tripsWithDeleted.startsAt),
    desc(tripReviews.publishedAt),
    desc(tripReviews.id),
  ] as const;
}

function publicReviewFromRow(row: {
  id: string;
  rating: number;
  comment: string | null;
  isStandout: boolean;
  fullName: string;
  tripTitle: string;
  tripIsPrivate: boolean;
  divedAt: Date;
  publishedAt: Date | null;
  replyBody: string | null;
  shopName: string;
}): PublicReview | null {
  if (!row.publishedAt) return null;
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    isStandout: row.isStandout,
    reviewer: reviewerDisplayName(row.fullName),
    tripTitle: row.tripIsPrivate ? null : row.tripTitle,
    divedAt: row.divedAt,
    publishedAt: row.publishedAt,
    reply: row.replyBody ? { body: row.replyBody, shopName: row.shopName } : null,
  };
}

async function fetchPublicReviewRows(
  db: DbExecutor,
  shopId: string,
  options: { limit?: number; offset?: number; includeBareRatings?: boolean } = {},
) {
  const scope = options.includeBareRatings
    ? publishedReviewScope(shopId)
    : publicWrittenReviewScope(shopId);
  return db
    .select({
      id: tripReviews.id,
      rating: tripReviews.rating,
      comment: tripReviews.comment,
      isStandout: tripReviews.isStandout,
      fullName: peopleWithRemoved.fullName,
      tripTitle: tripsWithDeleted.title,
      tripIsPrivate: tripsWithDeleted.isPrivate,
      divedAt: tripsWithDeleted.startsAt,
      publishedAt: tripReviews.publishedAt,
      replyBody: reviewReplies.body,
      shopName: shops.name,
    })
    .from(tripReviews)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, tripReviews.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripReviews.tripId))
    .innerJoin(shops, eq(shops.id, tripReviews.shopId))
    .leftJoin(reviewReplies, liveReplyJoin())
    .where(scope)
    .orderBy(...publicReviewOrder())
    .limit(options.limit ?? Number.MAX_SAFE_INTEGER)
    .offset(options.offset ?? 0);
}

/**
 * The schedule's curated preview, newest first. Only rows carrying words are
 * listed there: a bare rating counts toward the average, but the archive still
 * gives customers a complete view of every released rating.
 */
export async function listPublishedShopReviews(
  db: DbExecutor,
  shopId: string,
  limit: number = PUBLIC_REVIEW_PAGE_SIZE,
): Promise<PublicReview[]> {
  const rows = await fetchPublicReviewRows(db, shopId, { limit });
  return rows.flatMap((row) => {
    const review = publicReviewFromRow(row);
    return review ? [review] : [];
  });
}

/** How many divers' words sit under a trip's plan. */
const SITE_REVIEW_LIMIT = 2;

export type SiteReview = {
  id: string;
  comment: string;
  /** First name and last initial (`reviewerDisplayName`). */
  reviewer: string;
  divedAt: Date;
};

/**
 * **What earlier divers said about these sites**:
 * up to {@link SITE_REVIEW_LIMIT} published reviews with words, from
 * departures that went to any of `siteIds`, by the departure's own site or a
 * planned dive's. The same release the shop's public reviews already pass
 * (published, written) and the same newest-day-first order, so this shows
 * nothing the shop's review archive does not already show; it only puts the
 * words beside the place they are about.
 *
 * A review is about a whole departure, so a two-site day's review sits under
 * both sites' trips; the departure is what the diver remembers, and the date
 * says which one it was.
 */
export async function listSiteReviews(
  db: DbExecutor,
  shopId: string,
  siteIds: readonly string[],
  limit: number = SITE_REVIEW_LIMIT,
): Promise<SiteReview[]> {
  if (siteIds.length === 0) return [];
  const ids = [...new Set(siteIds)];
  const wentThere = exists(
    db
      .select({ one: tripDives.id })
      .from(tripDives)
      .where(and(eq(tripDives.tripId, tripsWithDeleted.id), inArray(tripDives.diveSiteId, ids))),
  );
  const rows = await db
    .select({
      id: tripReviews.id,
      comment: tripReviews.comment,
      fullName: peopleWithRemoved.fullName,
      divedAt: tripsWithDeleted.startsAt,
    })
    .from(tripReviews)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, tripReviews.personId))
    .innerJoin(
      tripsWithDeleted,
      and(
        eq(tripsWithDeleted.id, tripReviews.tripId),
        eq(tripsWithDeleted.shopId, tripReviews.shopId),
      ),
    )
    .innerJoin(shops, eq(shops.id, tripReviews.shopId))
    // Never a private charter's: beside a public departure to the same site,
    // its date would say where that group dived and when (security review of
    // layer r5-3, N1). The archive only hides such a trip's title.
    .where(
      and(
        publicWrittenReviewScope(shopId),
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.isPrivate, false),
        wentThere,
      ),
    )
    .orderBy(...publicReviewOrder())
    .limit(limit);
  return rows.flatMap((row) =>
    row.comment?.trim()
      ? [
          {
            id: row.id,
            comment: row.comment.trim(),
            reviewer: reviewerDisplayName(row.fullName),
            divedAt: row.divedAt,
          },
        ]
      : [],
  );
}

export type PublicReviewPage = {
  reviews: PublicReview[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * The archive's *written* reviews, paged so it cannot make a page unbounded.
 *
 * Bare ratings are deliberately not rows any more: the archive used to render
 * every comment-less rating as its own stars-name-date row, which restated the
 * aggregate one rating at a time across five pages. They stay fully accounted for — the aggregate's
 * count
 * and `getShopRatingDistribution`'s per-star rows carry every released rating
 * — and the paged list keeps only the reviews with something to read. The
 * count shares the row query's exact scope, or the pager promises pages that
 * render nothing.
 */
export async function listPublishedShopReviewsPage(
  db: DbExecutor,
  shopId: string,
  options: { page?: number; limit?: number } = {},
): Promise<PublicReviewPage> {
  const pageSize = options.limit ?? PUBLIC_REVIEW_ARCHIVE_PAGE_SIZE;
  const scope = publicWrittenReviewScope(shopId);
  const paged = await offsetPage({
    page: options.page,
    pageSize,
    countRows: async () => {
      const [row] = await db.select({ total: count() }).from(tripReviews).where(scope);
      return row?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      fetchPublicReviewRows(db, shopId, {
        limit,
        offset,
        includeBareRatings: false,
      }),
  });
  return {
    reviews: paged.rows.flatMap((row) => {
      const review = publicReviewFromRow(row);
      return review ? [review] : [];
    }),
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/**
 * Every released rating counted per star — where the archive's bare ratings
 * live now (see `listPublishedShopReviewsPage`). Missing stars are simply
 * absent from the map; the surface decides whether a zero row is worth a line.
 */
export async function getShopRatingDistribution(
  db: DbExecutor,
  shopId: string,
): Promise<Map<number, number>> {
  const rows = await db
    .select({ rating: tripReviews.rating, total: count() })
    .from(tripReviews)
    .where(publishedReviewScope(shopId))
    .groupBy(tripReviews.rating);
  return new Map(rows.map((row) => [row.rating, row.total]));
}

export type StaffReview = {
  id: string;
  rating: number;
  comment: string | null;
  isStandout: boolean;
  isPublished: boolean;
  isHidden: boolean;
  /** The current recorded case for a hidden review, never a stale prior hide. */
  hiddenReason: ReviewModerationReason | null;
  hiddenReasonNote: string | null;
  hiddenAt: Date | null;
  hiddenBy: string | null;
  /** Staff see who actually wrote it — the abbreviation is a public-page rule, not an internal one. */
  diverName: string;
  personId: string;
  tripId: string;
  tripTitle: string;
  divedAt: Date;
  createdAt: Date;
  /** The shop's live public reply under it, or null (batch 4, K2). */
  replyBody: string | null;
  /**
   * The thanks the diver left a crew member: the optional line, who it is for,
   * and staff's ruling, null while it waits.
   */
  crewThanks: string | null;
  crewThanksFor: string | null;
  crewThanksRuling: CrewThanksRuling | null;
};

/** How many reviews the moderation queue shows per page. */
export const STAFF_REVIEW_PAGE_SIZE = PAGE_SIZE.list;

export type StaffReviewPage = {
  reviews: StaffReview[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * Which slice of the queue a staff read asks for — the three groups the
 * moderation page is now made of (ADR 20260827-people-not-lists, decision 3).
 *
 * - `waiting` — unpublished with no current hide: the worklist, read whole.
 * - `moderated` — everything already ruled on, published before hidden.
 * - `all` — the shop's reviews in one run, newest first.
 *
 * `waiting` and `moderated` partition `all`: a row that is published is not
 * waiting, and a hide recorded *before* the row's own `updated_at` is a stale
 * one that no longer counts (`hiddenReviewExists`).
 */
export type StaffReviewScope = "all" | "waiting" | "moderated";

/**
 * **"3 stars and under" and "With a comment"**:
 * the two narrowings an owner reaches for in a long record, so the 3-star
 * "we sat at the dock forty minutes" is found without paging. Applied to both
 * groups and to their counts alike, so a header never counts rows the list
 * does not show.
 */
const STAFF_REVIEW_NARROWS = ["low", "comment"] as const;
export type StaffReviewNarrow = (typeof STAFF_REVIEW_NARROWS)[number];

/** A `?show=` value, narrowed; anything else is no narrowing. */
export function staffReviewNarrow(raw: string | undefined): StaffReviewNarrow | null {
  return STAFF_REVIEW_NARROWS.find((narrow) => narrow === raw) ?? null;
}

/** A thanks to the crew no staffer has ruled on yet. */
const crewThanksWaiting = and(
  isNotNull(tripReviews.crewThanksPersonId),
  isNull(tripReviews.crewThanksRuling),
);

/**
 * The worklist: an unpublished review with no current hide, and, for a reader
 * who may read the crew's thanks, any review whose thanks waits on a ruling.
 * `moderated` is everything else, so the two still partition `all`.
 */
function waitingWhere(hidden: ReturnType<typeof hiddenReviewExists>, withCrewThanks: boolean) {
  const review = and(eq(tripReviews.isPublished, false), not(hidden));
  return withCrewThanks ? or(review, crewThanksWaiting) : review;
}

function narrowWhere(narrow: StaffReviewNarrow | null | undefined) {
  if (narrow === "low") return lte(tripReviews.rating, 3);
  if (narrow === "comment") return sql`length(trim(coalesce(${tripReviews.comment}, ''))) > 0`;
  return undefined;
}

/**
 * The moderation queue: this shop's reviews, one page at a time (ordered by
 * creation, then id for a stable tiebreak) so a shop with years of trips costs
 * one page, not the whole table.
 *
 * Offset-paged, like the roster and the orders index. It was a forward-only
 * keyset cursor, which meant a staffer three pages into the queue had "Show
 * more" and "Back to top" and nothing in between — no way back one page, and
 * no way to see how much queue was left (ADR 20260803-one-pagination-model).
 *
 * **`scope` is a `where` clause and, for `moderated`, a sort.** The page
 * reads the waiting worklist whole and pages only what has been ruled on, so
 * that list has to arrive with the published run before the hidden one —
 * otherwise the two groups it renders would interleave across a page boundary
 * and "Hidden — 3" would show one row on page 1 and two on page 4. `desc` on
 * a boolean is `true` first in Postgres, which is the published run.
 */
export async function listShopReviewsForStaff(
  db: DbExecutor,
  shopId: string,
  options: {
    page?: number;
    limit?: number;
    scope?: StaffReviewScope;
    narrow?: StaffReviewNarrow | null;
    /** Owner or manager only: the thanks to the crew is read by the crew member and those who may reply to reviews. */
    withCrewThanks?: boolean;
  } = {},
): Promise<StaffReviewPage> {
  const hidden = hiddenReviewExists(db);
  const moderationActor = alias(includingRemoved(peopleWithRemoved), "review_moderation_actor");
  const thankedCrew = alias(includingRemoved(peopleWithRemoved), "review_thanked_crew");
  const waiting = waitingWhere(hidden, options.withCrewThanks ?? false);
  const scope = and(
    eq(tripReviews.shopId, shopId),
    options.scope === "waiting" ? waiting : undefined,
    options.scope === "moderated" ? not(waiting) : undefined,
    narrowWhere(options.narrow),
  );
  // One spread in the final argument position, not a conditional spread mid-call:
  // `orderBy` takes a rest parameter, and TypeScript only accepts a spread
  // followed by further arguments when the spread has a tuple type.
  const order = [
    ...(options.scope === "moderated" ? [desc(tripReviews.isPublished)] : []),
    desc(tripReviews.createdAt),
    desc(tripReviews.id),
  ];

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? STAFF_REVIEW_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db.select({ total: count() }).from(tripReviews).where(scope);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          id: tripReviews.id,
          rating: tripReviews.rating,
          comment: tripReviews.comment,
          isStandout: tripReviews.isStandout,
          isPublished: tripReviews.isPublished,
          isHidden: sql<boolean>`${tripReviews.isPublished} = false and ${hidden}`,
          diverName: peopleWithRemoved.fullName,
          personId: tripReviews.personId,
          tripId: tripReviews.tripId,
          tripTitle: tripsWithDeleted.title,
          divedAt: tripsWithDeleted.startsAt,
          createdAt: tripReviews.createdAt,
          updatedAt: tripReviews.updatedAt,
          replyBody: reviewReplies.body,
          crewThanks: options.withCrewThanks
            ? tripReviews.crewThanks
            : sql<string | null>`null::text`,
          crewThanksFor: options.withCrewThanks
            ? thankedCrew.fullName
            : sql<string | null>`null::text`,
          crewThanksRuling: options.withCrewThanks
            ? tripReviews.crewThanksRuling
            : sql<CrewThanksRuling | null>`null`,
        })
        .from(tripReviews)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, tripReviews.personId),
        )
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripReviews.tripId))
        .leftJoin(reviewReplies, liveReplyJoin())
        .leftJoin(
          thankedCrew,
          and(eq(thankedCrew.id, tripReviews.crewThanksPersonId), eq(thankedCrew.shopId, shopId)),
        )
        .where(scope)
        .orderBy(...order)
        .limit(limit)
        .offset(offset),
  });

  // A hidden review's reason lives in its audit trail rather than on the
  // review row. Read only the current hide (not a prior version that a diver
  // later revised), and only for this page, so the staff list can explain its
  // own state without turning one screen into an unbounded event history.
  const reviewIds = paged.rows.map((review) => review.id);
  const currentHides =
    reviewIds.length === 0
      ? []
      : await db
          .select({
            reviewId: reviewModerationEvents.reviewId,
            reason: reviewModerationEvents.reason,
            reasonNote: reviewModerationEvents.reasonNote,
            occurredAt: reviewModerationEvents.occurredAt,
            recordedByName: moderationActor.fullName,
          })
          .from(reviewModerationEvents)
          .innerJoin(tripReviews, eq(tripReviews.id, reviewModerationEvents.reviewId))
          .innerJoin(
            moderationActor,
            and(
              eq(moderationActor.id, reviewModerationEvents.recordedByPersonId),
              eq(moderationActor.shopId, shopId),
            ),
          )
          .where(
            and(
              eq(reviewModerationEvents.shopId, shopId),
              inArray(reviewModerationEvents.reviewId, reviewIds),
              eq(reviewModerationEvents.action, "hidden"),
              gte(reviewModerationEvents.occurredAt, tripReviews.updatedAt),
            ),
          );
  const currentHideByReviewId = new Map(currentHides.map((hide) => [hide.reviewId, hide]));

  return {
    reviews: paged.rows.map(({ updatedAt: _updatedAt, ...review }) => {
      const hide = currentHideByReviewId.get(review.id);
      return {
        ...review,
        hiddenReason: hide?.reason ?? null,
        hiddenReasonNote: hide?.reasonNote ?? null,
        hiddenAt: hide?.occurredAt ?? null,
        hiddenBy: hide?.recordedByName ?? null,
      };
    }),
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/** How many reviews sit in each of the moderation page's three groups. */
export type StaffReviewGroupCounts = { waiting: number; published: number; hidden: number };

/**
 * The three group counts, each one counted over **its own group's exact
 * membership test** — the same predicates `listShopReviewsForStaff` scopes and
 * derives `isHidden` with.
 *
 * That equality is the point rather than an implementation detail. A group
 * label states a total the rows beneath it are a page of ("Published — 83",
 * three rows showing), so a count read from a nearby-but-different scope
 * promises a group that does not exist — the same failure the pager rule names
 * (AGENTS.md, "Paging a staff list"). Published and hidden are disjoint and
 * together are exactly what `scope: "moderated"` pages, so the pager's own
 * total and these two always agree.
 */
export async function countStaffReviewGroups(
  db: DbExecutor,
  shopId: string,
  narrow: StaffReviewNarrow | null = null,
  withCrewThanks = false,
): Promise<StaffReviewGroupCounts> {
  const hidden = hiddenReviewExists(db);
  const worklist = waitingWhere(hidden, withCrewThanks);
  const shop = and(eq(tripReviews.shopId, shopId), narrowWhere(narrow));
  const countWhere = async (where: ReturnType<typeof and>) => {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(tripReviews)
      .where(where);
    return row?.count ?? 0;
  };
  const [waiting, published, suppressed] = await queryAll(db, [
    () => countWhere(and(shop, worklist)),
    () => countWhere(and(shop, not(worklist), eq(tripReviews.isPublished, true))),
    () => countWhere(and(shop, not(worklist), eq(tripReviews.isPublished, false), hidden)),
  ]);
  return { waiting, published, hidden: suppressed };
}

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
