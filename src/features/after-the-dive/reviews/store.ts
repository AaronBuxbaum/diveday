import { asBoolean, asInteger, asOneOf, asText } from "@/db/platform/sql-values";
import type { PublicReview } from "@/lib/after-the-dive/public-review";
import { CREW_THANKS_RULINGS } from "@/lib/after-the-dive/reviews";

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
import type { ReviewModerationReason } from "./moderation";

/**
 * Shop, trip, and person come from the booking row, never the caller; a booking
 * that never sailed can't review (ADR 20260729-verified-diver-reviews).
 */

export type SubmitReviewResult =
  | { ok: true; published: boolean; updated: boolean }
  | { ok: false; reason: "not_found" | "did_not_dive" | "reviews_off" };

/**
 * An upsert on `booking_id`, so a replayed form revises the same row. New words
 * on a published review send it back to moderation.
 */
export async function submitTripReview(
  db: AppDb,
  input: {
    bookingId: string;
    rating: number;
    comment?: string | null;
    /**
     * `choice` is a `crewThanksChoice`, never a person id; one matching nobody on
     * this departure's crew is dropped. No choice takes an earlier thanks back.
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

    // A real upsert, so two submits racing on the unique booking index converge
    // on one review instead of one hitting a unique-constraint error.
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
  crewThanks: string | null;
  /** The menu value naming who it is for (`crewThanksChoice`), never their person id. */
  crewThanksChoice: string | null;
};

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
 * Published rows only, the same set the public archive renders. `since` scopes
 * it to reviews published on or after that instant.
 */
export async function getShopReviewAggregate(
  db: DbExecutor,
  shopId: string,
  options: { since?: Date } = {},
): Promise<ReviewAggregate> {
  const [row] = await db
    .select({
      count: count(),
      sum: sql`coalesce(sum(${tripReviews.rating}), 0)::int`.mapWith(asInteger),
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
 * Unpublished with a current `hidden` act: the reviews the shop removed itself
 * (ADR 20260813-review-moderation-has-a-floor). Deliberately not scoped by `since`.
 */
async function countSuppressedReviews(db: DbExecutor, shopId: string): Promise<number> {
  const [row] = await db
    .select({ count: count() })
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

/** One row at most, by the partial unique index `review_replies_review_live_unique`. */
function liveReplyJoin() {
  return and(
    eq(reviewReplies.reviewId, tripReviews.id),
    eq(reviewReplies.shopId, tripReviews.shopId),
    isNull(reviewReplies.deletedAt),
  );
}

const PUBLIC_REVIEW_PAGE_SIZE = PAGE_SIZE.preview;

export const PUBLIC_REVIEW_ARCHIVE_PAGE_SIZE = PAGE_SIZE.list;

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
 * A hide older than the diver's latest revision is ignored: that revision
 * starts unread again.
 */
export function hiddenReviewExists(db: DbExecutor) {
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

function publicReviewRows(db: DbExecutor, shopId: string) {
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
    .where(publicWrittenReviewScope(shopId))
    .orderBy(...publicReviewOrder())
    .$dynamic();
}

export async function listPublishedShopReviews(
  db: DbExecutor,
  shopId: string,
  limit: number = PUBLIC_REVIEW_PAGE_SIZE,
): Promise<PublicReview[]> {
  const rows = await publicReviewRows(db, shopId).limit(limit);
  return rows.flatMap((row) => {
    const review = publicReviewFromRow(row);
    return review ? [review] : [];
  });
}

const SITE_REVIEW_LIMIT = 2;

export type SiteReview = {
  id: string;
  comment: string;
  /** First name and last initial (`reviewerDisplayName`). */
  reviewer: string;
  divedAt: Date;
};

/**
 * Published written reviews from departures to any of `siteIds`, by the
 * departure's site or a planned dive's; a two-site day's review shows under both.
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
    // its date would say where that group dived and when.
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
 * Written reviews only; bare ratings live in `getShopRatingDistribution`. The
 * count shares the rows' exact scope, or the pager promises empty pages.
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
    fetchRows: async (offset, limit) => publicReviewRows(db, shopId).limit(limit).offset(offset),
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

/** Every released rating counted per star; a star with none is absent from the map. */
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
  /** The shop's live public reply under it, or null. */
  replyBody: string | null;
  /** The diver's thanks to a crew member, who it is for, and staff's ruling (null while it waits). */
  crewThanks: string | null;
  crewThanksFor: string | null;
  crewThanksRuling: CrewThanksRuling | null;
};

export const STAFF_REVIEW_PAGE_SIZE = PAGE_SIZE.list;

export type StaffReviewPage = {
  reviews: StaffReview[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * `waiting` (unpublished, no current hide) and `moderated` (ruled on, published
 * before hidden) partition `all` (ADR 20260827-people-not-lists).
 */
export type StaffReviewScope = "all" | "waiting" | "moderated";

/** Applied to both groups and their counts alike, so a header never counts rows the list hides. */
const STAFF_REVIEW_NARROWS = ["low", "comment"] as const;
export type StaffReviewNarrow = (typeof STAFF_REVIEW_NARROWS)[number];

export function staffReviewNarrow(raw: string | undefined): StaffReviewNarrow | null {
  return STAFF_REVIEW_NARROWS.find((narrow) => narrow === raw) ?? null;
}

const crewThanksWaiting = and(
  isNotNull(tripReviews.crewThanksPersonId),
  isNull(tripReviews.crewThanksRuling),
);

/**
 * The worklist: an unpublished review with no current hide, and, for a reader
 * who may read the crew's thanks, any review whose thanks waits on a ruling.
 * `moderated` is everything else, so the two still partition `all`.
 */
export function waitingWhere(
  hidden: ReturnType<typeof hiddenReviewExists>,
  withCrewThanks: boolean,
) {
  const review = and(eq(tripReviews.isPublished, false), not(hidden));
  return withCrewThanks ? or(review, crewThanksWaiting) : review;
}

function narrowWhere(narrow: StaffReviewNarrow | null | undefined) {
  if (narrow === "low") return lte(tripReviews.rating, 3);
  if (narrow === "comment") return sql`length(trim(coalesce(${tripReviews.comment}, ''))) > 0`;
  return undefined;
}

/**
 * For `moderated`, published sorts before hidden (`desc` on a boolean is `true`
 * first) so the two groups never interleave across a page boundary.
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
          isHidden: sql`${tripReviews.isPublished} = false and ${hidden}`.mapWith(asBoolean),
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
            : sql`null::text`.mapWith(asText).nullable(),
          crewThanksFor: options.withCrewThanks
            ? thankedCrew.fullName
            : sql`null::text`.mapWith(asText).nullable(),
          crewThanksRuling: options.withCrewThanks
            ? tripReviews.crewThanksRuling
            : sql`null::text`.mapWith(asOneOf(CREW_THANKS_RULINGS)).nullable(),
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

  // A hide's reason lives in the audit trail: read only the current hide, and
  // only for this page's rows.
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

export type StaffReviewGroupCounts = { waiting: number; published: number; hidden: number };

/**
 * Each count uses the same predicates `listShopReviewsForStaff` scopes with, so
 * a group label never totals rows that group cannot show.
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
    const [row] = await db.select({ count: count() }).from(tripReviews).where(where);
    return row?.count ?? 0;
  };
  const [waiting, published, suppressed] = await queryAll(db, [
    () => countWhere(and(shop, worklist)),
    () => countWhere(and(shop, not(worklist), eq(tripReviews.isPublished, true))),
    () => countWhere(and(shop, not(worklist), eq(tripReviews.isPublished, false), hidden)),
  ]);
  return { waiting, published, hidden: suppressed };
}
