import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { jsonOf } from "./json";
import { tripsWithDeleted } from "./trips";

/**
 * A photo a diver attaches to their own recap, scoped to that booking by its signed token. Staff
 * see them on the roster; the moderation seam is a delete.
 */
export const recapPhotos = pgTable(
  "recap_photos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    imageUrl: text("image_url").notNull(),
    caption: text("caption"),
    /**
     * **The diver chose to share this photo with the boat** (H-20261014-share-photo-with-boat, ADR
     * 20261016-shared-boat-photos), set once by the sharer's own tick, never by staff.
     */
    sharedWithBoatAt: timestamp("shared_with_boat_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("recap_photos_booking_idx").on(table.bookingId, table.createdAt),
    index("recap_photos_trip_idx").on(table.tripId, table.createdAt),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/**
 * A crew image kept with a departure's close-out, shared with every diver's recap.
 */
export const tripRecapPhotos = pgTable(
  "trip_recap_photos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    imageUrl: text("image_url").notNull(),
    uploadedByPersonId: uuid("uploaded_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("trip_recap_photos_shop_trip_idx").on(table.shopId, table.tripId, table.createdAt),
    sameShopKey(table.shopId, table.uploadedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/** Staff's ruling on a diver's thanks to the crew; null is waiting. */
export const crewThanksRuling = pgEnum("crew_thanks_ruling", ["passed", "held"]);

/**
 * A rating from a diver who provably dived, written only through their booking's signed recap
 * link; unique per booking (ADR 20260729-verified-diver-reviews). A bare rating publishes at once;
 * a comment waits for staff. Aggregates count published rows only.
 */
export const tripReviews = pgTable(
  "trip_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    rating: integer("rating").notNull(),
    comment: text("comment"),
    isStandout: boolean("is_standout").notNull().default(false),
    /** Null until published; the one record of it (`reviewPublished`). */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /**
     * **Thanks to one of the crew** (glossary "Crew thanks"): never published; read by staff and, once
     * passed on, the crew member named. Revising replaces it.
     */
    crewThanksPersonId: uuid("crew_thanks_person_id"),
    crewThanks: text("crew_thanks"),
    /**
     * `passed` reaches the crew member, `held` stays with the shop; null waits for moderation, so no
     * unread words reach the crew.
     */
    crewThanksRuling: crewThanksRuling("crew_thanks_ruling"),
    crewThanksRuledAt: timestamp("crew_thanks_ruled_at", { withTimezone: true }),
    /** Null while waiting, or once that staffer is erased. */
    crewThanksRuledByPersonId: uuid("crew_thanks_ruled_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("trip_reviews_booking_unique").on(table.bookingId),
    check(
      "trip_reviews_crew_thanks_shape",
      sql`(${table.crewThanks} is null or (${table.crewThanksPersonId} is not null and length(btrim(${table.crewThanks})) > 0 and length(${table.crewThanks}) <= 200)) and (${table.crewThanksRuling} is null or ${table.crewThanksPersonId} is not null) and ((${table.crewThanksRuling} is null) = (${table.crewThanksRuledAt} is null))`,
    ),
    // The crew member's own read; person first, so a deletion probes it too.
    index("trip_reviews_crew_thanks_idx")
      .on(table.crewThanksPersonId, table.shopId, table.createdAt)
      .where(sql`${table.crewThanksPersonId} is not null`),
    // The public aggregate and list, newest first.
    index("trip_reviews_shop_published_idx")
      .on(table.shopId, table.publishedAt)
      .where(sql`${table.publishedAt} is not null`),
    index("trip_reviews_shop_created_idx").on(table.shopId, table.createdAt),
    // The export and the erasure read a diver's reviews this way.
    index("trip_reviews_shop_person_idx").on(table.shopId, table.personId),
    check("trip_reviews_rating_range", sql`${table.rating} between 1 and 5`),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.crewThanksPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.crewThanksRuledByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    uniqueIndex("trip_reviews_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **The shop's public answer under a review** (glossary "Review reply"): one live reply per review,
 * signed with the shop's name. Plain text within `MAX_REVIEW_REPLY_LENGTH`, rendered as text, never
 * markup.
 */
export const reviewReplies = pgTable(
  "review_replies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    reviewId: uuid("review_id").notNull(),
    body: text("body").notNull(),
    /** Not shown publicly. */
    writtenByPersonId: uuid("written_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("review_replies_review_live_unique")
      .on(table.reviewId)
      .where(sql`${table.deletedAt} is null`),
    index("review_replies_shop_idx").on(table.shopId),
    check("review_replies_body_length", sql`length(trim(${table.body})) between 1 and 400`),
    sameShopKey(table.shopId, table.writtenByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.reviewId, tripReviews),
  ],
);

/**
 * Why a shop took a review down: a code (ADR 20260731-domain-layer-copy-leaks), and the short
 * list is the constraint (ADR 20260813-review-moderation-has-a-floor). `other` needs `reason_note`.
 */
export const reviewModerationReason = pgEnum("review_moderation_reason", [
  /** Abusive or harassing — aimed at a person rather than the diving. */
  "abusive",
  /** Names a member of staff or another diver. */
  "names_a_person",
  /** About a different trip, a different shop, or plainly not this dive. */
  "wrong_subject",
  /** Spam, an advertisement, or a test submission. */
  "spam",
  /** Something else, stated in `reason_note`. */
  "other",
]);

export const reviewModerationAction = pgEnum("review_moderation_action", ["published", "hidden"]);

/**
 * Every publish and hide, append-only (ADR 20260813-review-moderation-has-a-floor): only a
 * recorded `hidden` act tells suppression apart from unread, which decides whether DiveDay vouches
 * for the shop's average.
 */
export const reviewModerationEvents = pgTable(
  "review_moderation_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    reviewId: uuid("review_id").notNull(),
    action: reviewModerationAction("action").notNull(),
    /** A publish states no case. */
    reason: reviewModerationReason("reason"),
    /** Required when `reason` is `other`. */
    reasonNote: text("reason_note"),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    occurredAt: appNowTimestamp("occurred_at").notNull(),
  },
  (table) => [
    index("review_moderation_events_shop_idx").on(table.shopId, table.occurredAt),
    index("review_moderation_events_review_idx").on(table.reviewId),
    check(
      "review_moderation_events_hidden_has_reason",
      sql`${table.action} <> 'hidden' or ${table.reason} is not null`,
    ),
    check(
      "review_moderation_events_other_has_note",
      sql`${table.reason} <> 'other' or length(trim(coalesce(${table.reasonNote}, ''))) > 0`,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.reviewId, tripReviews),
  ],
);

/**
 * **What a diver's private pulse was about**, as a code (ADR 20260731-domain-layer-copy-leaks).
 * A short list by design; `other` uses `note`.
 */
export const recapPulseCategory = pgEnum("recap_pulse_category", [
  /** Rental kit: fit, condition, what was missing. */
  "gear",
  /** The dive brief and what it did or did not cover. */
  "briefing",
  /** The vessel itself: space, shade, the head, the ladder. */
  "boat",
  /** When things happened against when they were said to. */
  "timing",
  /** Anything these four do not describe; `note` carries it. */
  "other",
]);

/**
 * **The private twin of a review**: just for the shop, never public, and never counted as a
 * review anywhere. `shop_id`, `trip_id` and `person_id` come from the booking, never the form.
 */
export const recapPulses = pgTable(
  "recap_pulses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** The jsonb-array shape `trip_requirements.required_specialties` uses. */
    categories: jsonOf("categories", z.array(z.enum(recapPulseCategory.enumValues)))
      .notNull()
      .default([]),
    /** Optional, bounded at `MAX_RECAP_PULSE_NOTE_LENGTH`. */
    note: text("note"),
    /** Null is open. */
    addressedAt: timestamp("addressed_at", { withTimezone: true }),
    addressedByPersonId: uuid("addressed_by_person_id"),
    /**
     * **The diver's way back**: clearing every category soft-deletes it.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // One live pulse per booking.
    uniqueIndex("recap_pulses_booking_live_unique")
      .on(table.bookingId)
      .where(sql`${table.deletedAt} is null`),
    index("recap_pulses_person_idx").on(table.personId),
    index("recap_pulses_shop_open_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.addressedAt} is null and ${table.deletedAt} is null`),
    // A live pulse names at least one category; an empty one is a withdrawal.
    check(
      "recap_pulses_live_has_category",
      sql`${table.deletedAt} is not null or jsonb_array_length(${table.categories}) > 0`,
    ),
    check(
      "recap_pulses_addressed_has_actor",
      sql`(${table.addressedAt} is null) = (${table.addressedByPersonId} is null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.addressedByPersonId, peopleWithRemoved),
  ],
);
