import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { reviewModerationEvents } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import { ratingIsWithheld, reviewsToRepublishForRating } from "@/lib/after-the-dive/reviews";
import { fileScopedShopContext } from "@/test/db";
import {
  readReviewsAwaitingModeration,
  setReviewPublished,
  setReviewStandout,
  setReviewsPublished,
} from "./moderation";
import {
  getShopReviewAggregate,
  listPublishedShopReviews,
  listShopReviewsForStaff,
  submitTripReview,
} from "./store";
import { buildReviewContext } from "./store.test-support";

const OTHER_SHOP_ID = "00000000-0000-0000-0000-000000000000";

const ctx = fileScopedShopContext();
const reviewContext = (divers?: string[]) => buildReviewContext(ctx, divers);

describe("setReviewPublished", () => {
  it("can hide a waiting review directly without publishing it first", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 4, comment: "Still waiting" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;

    expect(
      await setReviewPublished(db, shop.id, review.id, false, {
        recordedByPersonId: ownerId,
        reason: "spam",
      }),
    ).toBe(true);
    expect((await readReviewsAwaitingModeration(db, shop.id)).count).toBe(0);
    expect(await listShopReviewsForStaff(db, shop.id, { scope: "waiting" })).toMatchObject({
      reviews: [],
      total: 0,
    });
    expect(await listShopReviewsForStaff(db, shop.id)).toMatchObject({
      reviews: [
        {
          id: review.id,
          isPublished: false,
          isHidden: true,
          hiddenReason: "spam",
          hiddenAt: expect.any(Date),
          hiddenBy: "Dana Reyes",
        },
      ],
      total: 1,
    });
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 0,
      average: null,
      suppressedCount: 1,
    });

    // Publishing is the inverse transition: it automatically clears Hidden
    // and returns the review to the public set.
    expect(
      await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId }),
    ).toBe(true);
    expect(await listShopReviewsForStaff(db, shop.id)).toMatchObject({
      reviews: [{ id: review.id, isPublished: true, isHidden: false, isStandout: false }],
    });
    expect(await getShopReviewAggregate(db, shop.id)).toMatchObject({
      count: 1,
      suppressedCount: 0,
    });

    // A new diver revision starts Unread again, even though the review has a
    // historical hidden event.
    await submitTripReview(db, {
      bookingId: bookingIds[0],
      rating: 4,
      comment: "A new version to read",
    });
    expect(await listShopReviewsForStaff(db, shop.id)).toMatchObject({
      reviews: [{ id: review.id, isPublished: false, isHidden: false }],
    });
    expect((await readReviewsAwaitingModeration(db, shop.id)).count).toBe(1);
  });

  it("records one act when a publish or a hide is sent twice", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 4, comment: "Sent twice" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    const publish = () =>
      setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    const hide = () =>
      setReviewPublished(db, shop.id, review.id, false, {
        recordedByPersonId: ownerId,
        reason: "spam",
      });

    expect([await publish(), await publish()]).toEqual([true, true]);
    expect(await setReviewsPublished(db, shop.id, [review.id], ownerId)).toBe(0);
    expect([await hide(), await hide()]).toEqual([true, "not_published"]);
    const acts = await db
      .select({ action: reviewModerationEvents.action })
      .from(reviewModerationEvents)
      .where(eq(reviewModerationEvents.reviewId, review.id));
    expect(acts.map((act) => act.action).sort()).toEqual(["hidden", "published"]);
  });

  it("refuses to moderate another shop's review", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 4, comment: "Nice day out" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;

    expect(
      await setReviewPublished(db, OTHER_SHOP_ID, review.id, true, {
        recordedByPersonId: ownerId,
      }),
    ).toBe("not_found");
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 0,
      average: null,
      suppressedCount: 0,
    });
    expect(
      await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId }),
    ).toBe(true);
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 1,
      average: 4,
      suppressedCount: 0,
    });
  });

  it("cannot publish a review after its diver has been anonymized", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, {
      bookingId: bookingIds[0],
      rating: 5,
      comment: "Please remove my name from this review.",
    });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    if (!review) throw new Error("expected a held review");

    await anonymizeDiver(db, {
      shopId: shop.id,
      personId: review.personId,
      actorPersonId: ownerId,
    });

    expect(
      await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId }),
    ).toBe("not_found");
    expect(await setReviewsPublished(db, shop.id, [review.id], ownerId)).toBe(0);
    expect(await listPublishedShopReviews(db, shop.id)).toEqual([]);
  });

  it("takes a review back down, dropping it from the list and the average", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 1, comment: "Not for me" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    expect(await setReviewStandout(db, shop.id, review.id, true)).toBe(true);
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 1,
      average: 1,
      suppressedCount: 0,
    });

    await setReviewPublished(db, shop.id, review.id, false, {
      recordedByPersonId: ownerId,
      reason: "spam",
    });
    // Hidden by a recorded act, so it counts against the shop's suppression
    // share even though it is out of the average
    // (ADR 20260813-review-moderation-has-a-floor).
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 0,
      average: null,
      suppressedCount: 1,
    });
    expect(await listPublishedShopReviews(db, shop.id)).toEqual([]);
    expect((await readReviewsAwaitingModeration(db, shop.id)).count).toBe(0);

    // Releasing a hidden review un-hides it, but a standout is a separate
    // public choice and must be selected again after the review was hidden.
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    expect(await listShopReviewsForStaff(db, shop.id)).toMatchObject({
      reviews: [{ id: review.id, isPublished: true, isHidden: false, isStandout: false }],
    });
  });
});

describe("setReviewsPublished", () => {
  it("releases every held review in one call and counts what actually changed", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext([
      "Diver One",
      "Diver Two",
      "Diver Three",
    ]);
    for (const [index, bookingId] of bookingIds.entries()) {
      await submitTripReview(db, { bookingId, rating: 4, comment: `Words ${index}` });
    }
    const waiting = (await listShopReviewsForStaff(db, shop.id, { scope: "waiting" })).reviews;
    expect(waiting).toHaveLength(3);

    expect(
      await setReviewsPublished(
        db,
        shop.id,
        waiting.map((review) => review.id),
        ownerId,
      ),
    ).toBe(3);
    expect((await readReviewsAwaitingModeration(db, shop.id)).count).toBe(0);
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 3,
      average: 4,
      suppressedCount: 0,
    });

    // Repeating the same selection changes nothing — already-published rows are
    // excluded, so a double submit cannot re-date the public list.
    expect(
      await setReviewsPublished(
        db,
        shop.id,
        waiting.map((review) => review.id),
        ownerId,
      ),
    ).toBe(0);
  });

  it("refuses another shop's ids, an empty selection, and anything not uuid-shaped", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 2, comment: "Held" });
    const [review] = (await listShopReviewsForStaff(db, shop.id, { scope: "waiting" })).reviews;

    expect(await setReviewsPublished(db, OTHER_SHOP_ID, [review.id], ownerId)).toBe(0);
    expect(await setReviewsPublished(db, shop.id, [], ownerId)).toBe(0);
    // A hand-crafted form post: a non-uuid is dropped before Postgres sees it,
    // so this is "nothing matched" rather than a 500.
    expect(await setReviewsPublished(db, shop.id, ["not-a-uuid", "'; drop table x"], ownerId)).toBe(
      0,
    );
    expect((await readReviewsAwaitingModeration(db, shop.id)).count).toBe(1);

    // …and the shop's own id still works, so none of the above was a false pass.
    expect(await setReviewsPublished(db, shop.id, [review.id, review.id], ownerId)).toBe(1);
  });
});

describe("review moderation is recorded", () => {
  it("refuses to hide a review without a reason, leaving it published", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 1, comment: "Not for me" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });

    expect(
      await setReviewPublished(db, shop.id, review.id, false, { recordedByPersonId: ownerId }),
    ).toBe("reason_required");
    // Nothing moved: the review is still up and still in the average.
    expect(await getShopReviewAggregate(db, shop.id)).toEqual({
      count: 1,
      average: 1,
      suppressedCount: 0,
    });
  });

  it("refuses “other” with no words, because that reason is the words", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 2, comment: "Odd one" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });

    expect(
      await setReviewPublished(db, shop.id, review.id, false, {
        recordedByPersonId: ownerId,
        reason: "other",
      }),
    ).toBe("note_required");
    expect(
      await setReviewPublished(db, shop.id, review.id, false, {
        recordedByPersonId: ownerId,
        reason: "other",
        reasonNote: "The diver asked us to take it down.",
      }),
    ).toBe(true);
  });

  it("writes the case to the trail, and writes none when releasing", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 1, comment: "Spam spam" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    await setReviewPublished(db, shop.id, review.id, false, {
      recordedByPersonId: ownerId,
      reason: "spam",
    });

    const trail = await db
      .select()
      .from(reviewModerationEvents)
      .where(eq(reviewModerationEvents.reviewId, review.id));
    expect(trail.map((row) => [row.action, row.reason])).toEqual([
      ["published", null],
      ["hidden", "spam"],
    ]);
    expect(trail.every((row) => row.recordedByPersonId === ownerId)).toBe(true);
  });

  it("shows staff the current hidden reason, including the words they supplied", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 2, comment: "A rough day" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    await setReviewPublished(db, shop.id, review.id, false, {
      recordedByPersonId: ownerId,
      reason: "other",
      reasonNote: "The review names a diver from another booking.",
    });

    expect((await listShopReviewsForStaff(db, shop.id)).reviews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: review.id,
          isHidden: true,
          hiddenReason: "other",
          hiddenReasonNote: "The review names a diver from another booking.",
        }),
      ]),
    );
  });

  it("counts a hidden review as suppressed, and stops once it is republished", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext(["A Diver", "B Diver"]);
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 5 });
    await submitTripReview(db, { bookingId: bookingIds[1], rating: 1, comment: "Rough day" });
    const [held] = (await listShopReviewsForStaff(db, shop.id, { scope: "waiting" })).reviews;

    // Waiting on a read is not suppression — nobody has ruled on it yet.
    expect((await getShopReviewAggregate(db, shop.id)).suppressedCount).toBe(0);

    await setReviewPublished(db, shop.id, held.id, true, { recordedByPersonId: ownerId });
    await setReviewPublished(db, shop.id, held.id, false, {
      recordedByPersonId: ownerId,
      reason: "wrong_subject",
    });
    expect((await getShopReviewAggregate(db, shop.id)).suppressedCount).toBe(1);

    await setReviewPublished(db, shop.id, held.id, true, { recordedByPersonId: ownerId });
    expect((await getShopReviewAggregate(db, shop.id)).suppressedCount).toBe(0);
  });

  /**
   * The whole chain the staff Reviews page renders from, driven through the
   * real writer rather than a hand-built aggregate: hiding reviews writes the
   * trail, the trail feeds `suppressedCount`, and that decides whether DiveDay
   * is still publishing the shop's rating
   * (ADR 20260813-review-moderation-has-a-floor).
   */
  it("crosses the suppression line as a shop hides its record, and comes back when told to", async () => {
    const { db, shop, ownerId } = await reviewContext();
    // Ten reviews means ten seats, which is more than any one seeded departure
    // has left — so they spread across the board the way a real shop's record
    // does. Seats are taken from whatever is genuinely free rather than a
    // hard-coded trip, so a change to the seed's booked counts cannot silently
    // turn this into a `trip_full` failure.
    const bookingIds: string[] = [];
    for (const trip of await upcomingTripsWithCounts(db, shop.id)) {
      const free = Math.min(trip.capacity - trip.booked, 10 - bookingIds.length);
      if (free <= 0) continue;
      const party = await createBookingParty(
        db,
        Array.from({ length: free }, (_, i) => ({
          actor: "staff" as const,
          shopId: shop.id,
          tripId: trip.id,
          fullName: `Record Diver ${bookingIds.length + i}`,
          email: `record-diver-${bookingIds.length + i}@example.com`,
        })),
      );
      if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
      bookingIds.push(...party.bookings.map((b) => b.bookingId));
      if (bookingIds.length === 10) break;
    }
    expect(bookingIds).toHaveLength(10);

    // Every review carries words, so each one waits for staff and every
    // publish is a recorded act — the state a real moderating shop is in.
    for (const bookingId of bookingIds) {
      await submitTripReview(db, { bookingId, rating: 4, comment: "A day on the reef." });
    }
    const held = (await listShopReviewsForStaff(db, shop.id, { scope: "waiting" })).reviews;
    expect(held).toHaveLength(10);
    for (const review of held) {
      await setReviewPublished(db, shop.id, review.id, true, { recordedByPersonId: ownerId });
    }

    const publishedEverything = await getShopReviewAggregate(db, shop.id);
    expect(publishedEverything.suppressedCount).toBe(0);
    expect(ratingIsWithheld(publishedEverything)).toBe(false);

    // Two hidden of ten judged is exactly one in five, which passes.
    for (const review of held.slice(0, 2)) {
      await setReviewPublished(db, shop.id, review.id, false, {
        recordedByPersonId: ownerId,
        reason: "spam",
      });
    }
    expect(ratingIsWithheld(await getShopReviewAggregate(db, shop.id))).toBe(false);

    // A third takes the shop over it. The denominator does not move — a hidden
    // review is still one the shop ruled on.
    await setReviewPublished(db, shop.id, held[2].id, false, {
      recordedByPersonId: ownerId,
      reason: "spam",
    });
    const curated = await getShopReviewAggregate(db, shop.id);
    expect(curated).toMatchObject({ count: 7, suppressedCount: 3 });
    expect(ratingIsWithheld(curated)).toBe(true);
    // And the page can tell the shop what it would take to undo — one review,
    // which is the number the warning banner interpolates.
    expect(reviewsToRepublishForRating(curated)).toBe(1);

    await setReviewPublished(db, shop.id, held[2].id, true, { recordedByPersonId: ownerId });
    expect(ratingIsWithheld(await getShopReviewAggregate(db, shop.id))).toBe(false);
  });
});

describe("readReviewsAwaitingModeration", () => {
  it("names the single waiting review, so Today's row can point straight at it", async () => {
    const { db, shop, bookingIds } = await reviewContext();
    await submitTripReview(db, {
      bookingId: bookingIds[0],
      rating: 5,
      comment: "Crew were superb",
    });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;

    expect(await readReviewsAwaitingModeration(db, shop.id)).toEqual({
      count: 1,
      onlyId: review.id,
    });
  });

  it("names nobody once there are two — there is no 'the' review to open", async () => {
    const { db, shop, bookingIds } = await reviewContext(["First Diver", "Second Diver"]);
    await submitTripReview(db, {
      bookingId: bookingIds[0],
      rating: 5,
      comment: "Crew were superb",
    });
    await submitTripReview(db, {
      bookingId: bookingIds[1],
      rating: 4,
      comment: "Good second dive",
    });

    expect(await readReviewsAwaitingModeration(db, shop.id)).toEqual({ count: 2, onlyId: null });
  });

  it("names nobody when the queue is empty", async () => {
    const { db, shop } = await reviewContext();

    expect(await readReviewsAwaitingModeration(db, shop.id)).toEqual({ count: 0, onlyId: null });
  });

  it("does not count — or name — a review a hide already ruled on", async () => {
    const { db, shop, ownerId, bookingIds } = await reviewContext();
    await submitTripReview(db, { bookingId: bookingIds[0], rating: 2, comment: "Nothing to see" });
    const [review] = (await listShopReviewsForStaff(db, shop.id)).reviews;
    await setReviewPublished(db, shop.id, review.id, false, {
      recordedByPersonId: ownerId,
      reason: "spam",
    });

    expect(await readReviewsAwaitingModeration(db, shop.id)).toEqual({ count: 0, onlyId: null });
  });
});
