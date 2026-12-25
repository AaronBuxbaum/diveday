import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { INTEREST_REPLY_MAX } from "@/lib/bookings/interest-reply-limit";
import { MESSAGE_CHANNELS } from "@/lib/messages/channels";
import { COURSE_INQUIRY_EXPERIENCE } from "@/lib/training/course-inquiry";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { courses } from "./courses";
import { currencyCode } from "./currency";
import { deals } from "./deals";
import { contactAddressCheck, emailCheck } from "./email-check";
import { tripsWithDeleted } from "./trips";

/**
 * `departure` (this boat), `date` (a day not on the board) or `anytime` (the last-minute list).
 */
export const interestScope = pgEnum("interest_scope", ["departure", "date", "anytime"]);

/** `diver`: their own form, or staff taking their call. `shop`: cold outreach. */
export const interestAskedBy = pgEnum("interest_asked_by", ["diver", "shop"]);

/**
 * `booked` is written only by staff seating from an interest, after the seat commits, never by the
 * booking transaction (ADR 20261017-one-interest-with-a-scope).
 */
export const interestClosedAs = pgEnum("interest_closed_as", [
  "booked",
  "done",
  "unsubscribed",
  "replied",
]);

/**
 * Mirrors `CourseInquiryExperience` (src/lib/training/course-inquiry.ts).
 */
export const interestExperience = pgEnum("interest_experience", COURSE_INQUIRY_EXPERIENCE);

/**
 * A person who wants a seat (ADR 20261017-one-interest-with-a-scope); never a booking, never
 * capacity. `askedAt` is a fact, not a queue position (ADR 20260813-wait-list-is-a-lead-list). Every
 * offer is a departure row pointing back via `parentInterestId`.
 */
export const interests = pgTable(
  "interests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    scope: interestScope("scope").notNull(),
    askedBy: interestAskedBy("asked_by").notNull(),
    /**
     * `set null`, or an erasure deleting a parent would raise 23503 and roll back every redaction.
     */
    parentInterestId: uuid("parent_interest_id").references((): AnyPgColumn => interests.id, {
      onDelete: "set null",
    }),
    /**
     * Null only for a person-less date interest (H-20260724-one-person-per-email) or a copy of one.
     */
    personId: uuid("person_id"),
    name: text("name"),
    email: text("email"),
    phone: text("phone"),

    // departure
    tripId: uuid("trip_id"),

    // date
    courseId: uuid("course_id"),
    /** In the diver's words. */
    interest: text("interest"),
    preferredDate: date("preferred_date", { mode: "string" }),
    alternateDate: date("alternate_date", { mode: "string" }),
    dateFlexible: boolean("date_flexible").notNull().default(false),
    experienceLevel: interestExperience("experience_level"),
    timing: text("timing"),
    message: text("message"),

    // anytime
    availableFrom: date("available_from", { mode: "string" }),
    availableUntil: date("available_until", { mode: "string" }),

    // every scope
    /** 1 to 20; required on a departure row. */
    partySize: integer("party_size"),
    askedAt: appNowTimestamp("asked_at").notNull(),
    /** Null is the diver's own form. */
    createdByPersonId: uuid("created_by_person_id"),

    // the offer (departure rows only)
    offeredAt: timestamp("offered_at", { withTimezone: true }),
    /**
     * The last commercial email; given back when the mail does not go, so only sent mail holds the
     * 24-hour window.
     */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    promoId: uuid("promo_id"),
    dealOfferedAt: timestamp("deal_offered_at", { withTimezone: true }),

    /**
     * **A private charter** (glossary "Charter inquiry"), date rows only. The quote is recorded only
     * once the reply carrying it went.
     */
    charter: boolean("charter").notNull().default(false),
    charterQuoteCents: integer("charter_quote_cents"),
    charterQuoteCurrency: currencyCode("charter_quote_currency"),
    charterQuotedAt: timestamp("charter_quoted_at", { withTimezone: true }),
    charterQuotedByPersonId: uuid("charter_quoted_by_person_id"),

    // the end
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedAs: interestClosedAs("closed_as"),
  },
  (table) => [
    check(
      "interests_scope_columns",
      sql`(
        (${table.scope} = 'departure'
          and ${table.tripId} is not null
          and ${table.courseId} is null
          and ${table.interest} is null
          and ${table.preferredDate} is null
          and ${table.alternateDate} is null
          and ${table.dateFlexible} = false
          and ${table.experienceLevel} is null
          and ${table.timing} is null
          and ${table.message} is null
          and ${table.availableFrom} is null
          and ${table.availableUntil} is null)
        or (${table.scope} = 'date'
          and ${table.tripId} is null
          and (${table.courseId} is not null or length(btrim(coalesce(${table.interest}, ''))) > 0)
          and ${table.availableFrom} is null
          and ${table.availableUntil} is null)
        or (${table.scope} = 'anytime'
          and ${table.tripId} is null
          and ${table.courseId} is null
          and ${table.interest} is null
          and ${table.preferredDate} is null
          and ${table.alternateDate} is null
          and ${table.dateFlexible} = false
          and ${table.experienceLevel} is null
          and ${table.timing} is null
          and ${table.message} is null
          and (${table.availableFrom} is null
            or ${table.availableUntil} is null
            or ${table.availableFrom} <= ${table.availableUntil}))
      )`,
    ),
    emailCheck("interests_email_canonical", table.email),
    check(
      "interests_has_a_person",
      sql`${table.scope} = 'date' or ${table.personId} is not null or ${table.parentInterestId} is not null`,
    ),
    check(
      "interests_offer_is_a_departure",
      sql`${table.scope} = 'departure' or (${table.offeredAt} is null and ${table.promoId} is null)`,
    ),
    check(
      "interests_emailed_after_offer",
      sql`${table.emailedAt} is null or ${table.offeredAt} is not null`,
    ),
    check("interests_charter_is_a_date", sql`not ${table.charter} or ${table.scope} = 'date'`),
    check(
      "interests_charter_quote",
      sql`(${table.charterQuoteCents} is null) = (${table.charterQuotedAt} is null)
        and (${table.charterQuotedAt} is null) = (${table.charterQuotedByPersonId} is null)
        and (${table.charterQuoteCents} is null) = (${table.charterQuoteCurrency} is null)
        and (${table.charterQuoteCents} is null or (${table.charter} and ${table.charterQuoteCents} > 0))`,
    ),
    check(
      "interests_closed_together",
      sql`(${table.closedAt} is null) = (${table.closedAs} is null)`,
    ),
    check(
      "interests_party_size_range",
      sql`(${table.partySize} is not null or ${table.scope} <> 'departure') and (${table.partySize} is null or ${table.partySize} between 1 and 20)`,
    ),
    // One row per person per departure.
    uniqueIndex("interests_departure_person_unique")
      .on(table.tripId, table.personId)
      .where(sql`${table.scope} = 'departure' and ${table.personId} is not null`),
    uniqueIndex("interests_departure_parent_unique")
      .on(table.tripId, table.parentInterestId)
      .where(sql`${table.scope} = 'departure' and ${table.parentInterestId} is not null`),
    uniqueIndex("interests_shop_id_id_unique").on(table.shopId, table.id),
    uniqueIndex("interests_anytime_shop_person_unique")
      .on(table.shopId, table.personId)
      .where(sql`${table.scope} = 'anytime'`),
    index("interests_departure_idx")
      .on(table.shopId, table.tripId, table.askedAt)
      .where(sql`${table.scope} = 'departure'`),
    index("interests_date_preferred_idx")
      .on(table.shopId, table.preferredDate)
      .where(sql`${table.scope} = 'date' and ${table.closedAt} is null`),
    index("interests_date_alternate_idx")
      .on(table.shopId, table.alternateDate)
      .where(sql`${table.scope} = 'date' and ${table.closedAt} is null`),
    index("interests_anytime_open_idx")
      .on(table.shopId)
      .where(sql`${table.scope} = 'anytime' and ${table.closedAt} is null`),
    index("interests_person_idx").on(table.personId),
    index("interests_created_by_person_idx").on(table.createdByPersonId),
    index("interests_parent_idx").on(table.parentInterestId),
    index("interests_course_idx").on(table.courseId),
    index("interests_promo_idx").on(table.promoId),
    index("interests_shop_asked_idx").on(table.shopId, table.askedAt),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.charterQuotedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.courseId, courses),
    sameShopKey(table.shopId, table.parentInterestId, table),
    sameShopKey(table.shopId, table.promoId, deals),
  ],
);

export type Interest = typeof interests.$inferSelect;

/**
 * One seated booking answering one seat of an anonymous date-request offer; every linked booking
 * stays on the first one's departure.
 */
export const dateRequestOfferBookings = pgTable(
  "date_request_offer_bookings",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    interestId: uuid("interest_id")
      .notNull()
      .references(() => interests.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id").notNull().primaryKey(),
  },
  (table) => [
    foreignKey({
      name: "date_request_offer_bookings_shop_interest_fk",
      columns: [table.shopId, table.interestId],
      foreignColumns: [interests.shopId, interests.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "date_request_offer_bookings_shop_booking_fk",
      columns: [table.shopId, table.bookingId],
      foreignColumns: [bookings.shopId, bookings.id],
    }).onDelete("cascade"),
    index("date_request_offer_bookings_shop_interest_idx").on(table.shopId, table.interestId),
  ],
);

export const interestReplyChannel = pgEnum("interest_reply_channel", MESSAGE_CHANNELS);

/**
 * `pending` until the provider answers; one still pending is a send a crash left unsettled.
 */
export const interestReplyStatus = pgEnum("interest_reply_status", [
  "pending",
  "sent",
  "failed",
  "not_configured",
]);

/**
 * **A reply the shop sent to a date request**, one row per attempt. Not a `staff_replies` row: a
 * date interest is person-less. Erasure blanks `to_address` and `body` (`scrubInterests`).
 */
export const interestReplies = pgTable(
  "interest_replies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    interestId: uuid("interest_id").notNull(),
    channel: interestReplyChannel("channel").notNull(),
    /** Null once the diver is erased. */
    toAddress: text("to_address"),
    /** Null once the diver is erased. */
    body: text("body"),
    /** The language of DiveDay's own words around it. */
    locale: text("locale").notNull(),
    sentByPersonId: uuid("sent_by_person_id").notNull(),
    status: interestReplyStatus("status").notNull(),
    providerMessageId: text("provider_message_id"),
    sendErrorCode: text("send_error_code"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "interest_replies_shop_interest_fk",
      columns: [table.shopId, table.interestId],
      foreignColumns: [interests.shopId, interests.id],
    }).onDelete("cascade"),
    contactAddressCheck("interest_replies_to_address_canonical", table.toAddress),
    check(
      "interest_replies_body_bounded",
      sql`${table.body} is null or (length(btrim(${table.body})) > 0 and length(${table.body}) <= ${sql.raw(String(INTEREST_REPLY_MAX))})`,
    ),
    index("interest_replies_shop_interest_idx").on(table.shopId, table.interestId, table.sentAt),
    index("interest_replies_sent_by_person_idx").on(table.sentByPersonId),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
  ],
);

export type InterestReply = typeof interestReplies.$inferSelect;
