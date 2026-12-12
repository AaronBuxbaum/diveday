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
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { courses } from "./courses";
import { knownCurrency } from "./currency";
import { deals } from "./payments";
import { tripsWithDeleted } from "./trips";

/**
 * Everyone who wants a seat: one table, one lifecycle (ADR
 * 20261017-one-interest-with-a-scope). Staff see **Who wants in** and **Offer a
 * seat**, never the table's name.
 */

/**
 * What the interest asked for: `departure` (this boat), `date` (a day that is not
 * on the board) or `anytime` (the last-minute list, "tell me if something
 * opens").
 */
export const interestScope = pgEnum("interest_scope", ["departure", "date", "anytime"]);

/** `diver`: their own form, or staff taking their call. `shop`: cold outreach. */
export const interestAskedBy = pgEnum("interest_asked_by", ["diver", "shop"]);

/**
 * How an interest ended. `booked` is written only by staff seating someone *from* a
 * interest, after the seat commits (never by the booking transaction, ADR
 * 20261017-one-interest-with-a-scope, R1); `done` by a staffer's tick; `replied` by a
 * reply from the Requests page that went (`interest_replies`);
 * `unsubscribed` by the diver on an anytime interest.
 */
export const interestClosedAs = pgEnum("interest_closed_as", [
  "booked",
  "done",
  "unsubscribed",
  "replied",
]);

/**
 * The one question that changes what the shop replies with to a date request:
 * enrollment, referral to an earlier course, or a card the desk reviews first.
 * Mirrors `CourseInquiryExperience` in src/lib/training/course-inquiry.ts.
 */
export const interestExperience = pgEnum("interest_experience", [
  "never",
  "tried",
  "certified",
  "lapsed",
]);

/**
 * A person who wants a seat. It is deliberately not a booking: an interest never
 * consumes capacity or appears on a manifest, and `bookings.ts` never reads or
 * writes it. `askedAt` is when they asked (a fact, not a queue position, ADR
 * 20260813-wait-list-is-a-lead-list); a carried row keeps the original.
 *
 * Each scope owns its columns and the checks below keep the others null. Every
 * offer is a **departure** row: offering a seat to a date or anytime interest
 * copies it to one, with `parentInterestId` pointing back.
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
     * The interest this row was copied from: a date interest attached to a new
     * departure, an anytime interest offered one, a departure interest carried or
     * rolled. `on delete set null`, or an erasure that deletes a parent would
     * raise 23503 and roll back every other redaction with it.
     */
    parentInterestId: uuid("parent_interest_id").references((): AnyPgColumn => interests.id, {
      onDelete: "set null",
    }),
    /**
     * Null only for a date interest (deliberately person-less, H-20260724-one-person-per-email: no person row
     * is made for a stranger's form) or a departure row copied from one.
     */
    personId: uuid("person_id").references(() => peopleWithRemoved.id),
    /** The contact snapshot a person-less interest keeps. */
    name: text("name"),
    email: text("email"),
    phone: text("phone"),

    // departure
    tripId: uuid("trip_id").references(() => tripsWithDeleted.id),

    // date
    courseId: uuid("course_id").references(() => courses.id),
    /** What an ordinary dive request is about, in the diver's words. */
    interest: text("interest"),
    preferredDate: date("preferred_date", { mode: "string" }),
    alternateDate: date("alternate_date", { mode: "string" }),
    /** "Any of these, or near them" (`groupDateRequests`). */
    dateFlexible: boolean("date_flexible").notNull().default(false),
    experienceLevel: interestExperience("experience_level"),
    /** Free prose: "the week of 12 August". */
    timing: text("timing"),
    message: text("message"),

    // anytime
    availableFrom: date("available_from", { mode: "string" }),
    availableUntil: date("available_until", { mode: "string" }),

    // every scope
    /** The joiner and whoever dives with them, 1 to 20; required on a departure row. */
    partySize: integer("party_size"),
    askedAt: appNowTimestamp("asked_at").notNull(),
    /** Null is the diver's own form. */
    createdByPersonId: uuid("created_by_person_id").references(() => peopleWithRemoved.id),

    // the offer (departure rows only)
    offeredAt: timestamp("offered_at", { withTimezone: true }),
    /**
     * An offer's last commercial email, sent or still sending; null when none
     * went. Taken by the send's claim and given back when the mail does not go,
     * so only mail that went holds the 24-hour window.
     */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    /** The last-minute deal this offer carried. */
    promoId: uuid("promo_id").references(() => deals.id),

    /**
     * **A private charter** (glossary "Charter inquiry"): the
     * asker wants a boat for their own group on the day, not seats among
     * strangers. Date rows only. The quote is the shop's price for the whole
     * boat, in the shop's currency at the moment it was sent, recorded with who
     * sent it only once the reply carrying it went (`sendInterestReply`). The
     * booking is the ordinary request path: the builder makes the private
     * departure and the party is offered its seats from it.
     */
    charter: boolean("charter").notNull().default(false),
    charterQuoteCents: integer("charter_quote_cents"),
    charterQuoteCurrency: text("charter_quote_currency"),
    charterQuotedAt: timestamp("charter_quoted_at", { withTimezone: true }),
    charterQuotedByPersonId: uuid("charter_quoted_by_person_id").references(
      () => peopleWithRemoved.id,
    ),

    // the end
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedAs: interestClosedAs("closed_as"),
  },
  (table) => [
    knownCurrency(table.charterQuoteCurrency),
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
    // A quote is an amount, a currency, a moment and an author, on a charter.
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
    // One row per person per departure: a diver who is waiting and is then
    // invited cold is the same row.
    uniqueIndex("interests_departure_person_unique")
      .on(table.tripId, table.personId)
      .where(sql`${table.scope} = 'departure' and ${table.personId} is not null`),
    // A date interest attached to a departure twice is one row.
    uniqueIndex("interests_departure_parent_unique")
      .on(table.tripId, table.parentInterestId)
      .where(sql`${table.scope} = 'departure' and ${table.parentInterestId} is not null`),
    uniqueIndex("interests_shop_id_id_unique").on(table.shopId, table.id),
    uniqueIndex("interests_anytime_shop_person_unique")
      .on(table.shopId, table.personId)
      .where(sql`${table.scope} = 'anytime'`),
    // The panel's first group.
    index("interests_departure_idx")
      .on(table.shopId, table.tripId, table.askedAt)
      .where(sql`${table.scope} = 'departure'`),
    // `/requests`, the board's "asked" row and the panel's "within reach" read.
    index("interests_date_preferred_idx")
      .on(table.shopId, table.preferredDate)
      .where(sql`${table.scope} = 'date' and ${table.closedAt} is null`),
    index("interests_date_alternate_idx")
      .on(table.shopId, table.alternateDate)
      .where(sql`${table.scope} = 'date' and ${table.closedAt} is null`),
    // The panel's third group and Today's last-minute count.
    index("interests_anytime_open_idx")
      .on(table.shopId)
      .where(sql`${table.scope} = 'anytime' and ${table.closedAt} is null`),
    // Foreign-key probes.
    index("interests_person_idx").on(table.personId),
    index("interests_created_by_person_idx").on(table.createdByPersonId),
    index("interests_parent_idx").on(table.parentInterestId),
    index("interests_course_idx").on(table.courseId),
    index("interests_promo_idx").on(table.promoId),
    // The weekly digest and new-interest alerts.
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
 * One successfully seated booking answering one seat of a specific anonymous
 * date-request offer. All bookings linked to the same request stay on the
 * departure selected by its first linked booking; cancellation frees its seat
 * but preserves that departure choice. A party can be seated in several
 * bookings; keeping one row per booking preserves the unseated part of its offer.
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
    /** A booking answers at most one offered request. */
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

/** The way a reply to a date interest went: the diver's email, or a text (SMS or the shop's WhatsApp). */
export const interestReplyChannel = pgEnum("interest_reply_channel", ["email", "sms", "whatsapp"]);

/**
 * Where a reply stands: `pending` from the moment the request is closed until
 * the provider has answered, then the delivery trail's outcome
 * (`notification_delivery_status`). A row still `pending` is a send that never
 * settled, which a crash between the two steps leaves behind; Date requests
 * says so on that request ("Reply may not have been sent").
 */
export const interestReplyStatus = pgEnum("interest_reply_status", [
  "pending",
  "sent",
  "failed",
  "not_configured",
]);

/**
 * **A reply the shop sent to a date request from DiveDay**: the
 * words, where they went, who sent them and what the provider said. One row per
 * attempt, so a reply that did not go is on record beside the one that did; the
 * request closes as `replied` when the reply is claimed and reopens on a send
 * that did not go (`sendInterestReply`, src/features/bookings/interest-replies.ts).
 *
 * Its own table rather than a `staff_replies` row, because a date interest is
 * deliberately person-less (H-20260724-one-person-per-email) and that table is
 * keyed by a person and a message. The outcome vocabulary is the delivery
 * trail's, plus `pending` (`interest_reply_status`). `to_address` and `body` are the
 * stranger's contact and a sentence about them, so the erasure that blanks the
 * interest blanks them too (`scrubInterests`); the row keeps that a reply went.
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
    /** The address or E.164 number it went to; null once the diver is erased. */
    toAddress: text("to_address"),
    /** The staffer's words, as sent; null once the diver is erased. */
    body: text("body"),
    /** The language DiveDay's own words around the reply were in. */
    locale: text("locale").notNull(),
    /** The staffer who sent it. */
    sentByPersonId: uuid("sent_by_person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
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
    // `INTEREST_REPLY_MAX` (src/features/bookings/interest-reply.ts), held here too.
    check(
      "interest_replies_body_bounded",
      sql`${table.body} is null or (length(btrim(${table.body})) > 0 and length(${table.body}) <= 1000)`,
    ),
    index("interest_replies_shop_interest_idx").on(table.shopId, table.interestId, table.sentAt),
    index("interest_replies_sent_by_person_idx").on(table.sentByPersonId),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
  ],
);

export type InterestReply = typeof interestReplies.$inferSelect;
