import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { courses } from "./courses";

/**
 * **The eLearning codes a shop bought, and who holds which** (ADR 20261120-course-elearning-codes).
 * A shop secret: never public or logged.
 */
export const courseElearningCodes = pgTable(
  "course_elearning_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    courseId: uuid("course_id").notNull(),
    code: text("code").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    /** Null while in stock. */
    bookingId: uuid("booking_id"),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    /** Null when the confirmation handed it out. */
    assignedByPersonId: uuid("assigned_by_person_id"),
    /** An unused code removed by staff, or one its student saw before the seat went to someone else. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("course_elearning_codes_code_unique")
      .on(t.shopId, t.courseId, t.code)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("course_elearning_codes_booking_unique")
      .on(t.bookingId)
      .where(sql`${t.bookingId} is not null`),
    index("course_elearning_codes_stock_idx")
      .on(t.shopId, t.courseId, t.createdAt)
      .where(sql`${t.bookingId} is null and ${t.deletedAt} is null`),
    check("course_elearning_codes_named", sql`length(btrim(${t.code})) > 0`),
    check(
      "course_elearning_codes_assigned_pair",
      sql`(${t.bookingId} is null) = (${t.assignedAt} is null)`,
    ),
    sameShopKey(t.shopId, t.bookingId, bookings),
    sameShopKey(t.shopId, t.assignedByPersonId, peopleWithRemoved),
    sameShopKey(t.shopId, t.courseId, courses),
  ],
);
