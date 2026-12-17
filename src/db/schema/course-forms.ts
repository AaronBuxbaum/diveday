import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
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
import { tripsWithDeleted } from "./trips";

/**
 * **Course forms** (ADR 20261008-course-forms): documents a course asks each student to sign on top
 * of the release. The shop pastes its own words; DiveDay ships none (H-20261007-request-supported-c-card).
 */

/**
 * A form's identity, holding no words, so a course's requirement survives every edit.
 */
export const courseForms = pgTable(
  "course_forms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * A medical statement: it always blocks boarding, whatever `COURSE_FORMS_BLOCK_BOARDING` says
     * (ADR 20261008-course-forms). A property of the identity, so changing it asks no new signature.
     */
    medicalScreening: boolean("medical_screening").notNull().default(false),
    /** Soft delete (ADR 20260820-every-delete-is-soft); required by no course. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("course_forms_shop_live_idx").on(table.shopId).where(sql`${table.deletedAt} is null`),
    uniqueIndex("course_forms_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * One version of a form's words, inserted on every edit and never updated. Only a signature on the
 * current version satisfies the course.
 */
export const courseFormVersions = pgTable(
  "course_form_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    formId: uuid("form_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("course_form_versions_form_version_unique").on(table.formId, table.version),
    index("course_form_versions_shop_form_idx").on(table.shopId, table.formId),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.formId, courseForms),
    uniqueIndex("course_form_versions_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * A course asking its students to sign a form, in order, or only those at or under an age. Soft
 * deleted when the course stops asking.
 */
export const courseFormRequirements = pgTable(
  "course_form_requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    courseId: uuid("course_id").notNull(),
    formId: uuid("form_id").notNull(),
    position: integer("position").notNull(),
    /**
     * Asked only of a student this age or younger on the first day, in the shop's zone (PADI 10615 is
     * for 10- and 11-year-olds). Null asks everyone.
     */
    maxAgeYears: integer("max_age_years"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    check(
      "course_form_requirements_max_age_sane",
      sql`${table.maxAgeYears} is null or (${table.maxAgeYears} >= 1 and ${table.maxAgeYears} <= 120)`,
    ),
    uniqueIndex("course_form_requirements_live_unique")
      .on(table.courseId, table.formId)
      .where(sql`${table.deletedAt} is null`),
    index("course_form_requirements_shop_course_idx").on(table.shopId, table.courseId),
    sameShopKey(table.shopId, table.courseId, courses),
    sameShopKey(table.shopId, table.formId, courseForms),
  ],
);

/**
 * **One student's signature on one form version, for one enrollment** (ADR 20261008-course-forms).
 * Immutable: title, version and body are snapshots. Only erasure and a guardian filling an empty
 * co-signature update a row. `signature_method` is the waiver's vocabulary.
 */
export const courseFormRecords = pgTable(
  "course_form_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    personId: uuid("person_id").notNull(),
    formId: uuid("form_id").notNull(),
    formVersionId: uuid("form_version_id").notNull(),
    formTitle: text("form_title").notNull(),
    formVersion: integer("form_version").notNull(),
    /** With the placeholders filled in. */
    formBody: text("form_body").notNull(),
    /**
     * The course, session and instructors as they stood at signing.
     */
    courseTitle: text("course_title").notNull(),
    tripId: uuid("trip_id").notNull(),
    /**
     * **The seat the form was signed from** when not the enrollment's own (a training mark). Outside the
     * seal.
     */
    signedViaBookingId: uuid("signed_via_booking_id"),
    instructorNames: text("instructor_names").notNull(),
    /**
     * The date on a paper copy; minor status is measured on it. Null online.
     */
    paperSignedOn: date("paper_signed_on"),
    /** Null only after erasure. */
    signedName: text("signed_name"),
    signatureMethod: text("signature_method").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id"),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
    guardianName: text("guardian_name"),
    guardianRelationship: text("guardian_relationship"),
    guardianSignatureMethod: text("guardian_signature_method"),
    guardianConsentedAt: timestamp("guardian_consented_at", { withTimezone: true }),
    guardianSignedAt: timestamp("guardian_signed_at", { withTimezone: true }),
    /** ADR 20260802-diver-data-erasure. */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    anonymizedByPersonId: uuid("anonymized_by_person_id"),
    /**
     * **The integrity seal over the signed evidence**, like `waiver_records.integrity_hash`
     * (`course-form-integrity.ts`): version 1 as signed, version 2 after erasure. Checked on export.
     */
    integrityHash: text("integrity_hash"),
    integrityVersion: integer("integrity_version"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    check(
      "course_form_records_integrity_whole",
      sql`(${table.integrityHash} is null) = (${table.integrityVersion} is null)`,
    ),
    // One signature per enrollment per version; a double submit settles on the first.
    uniqueIndex("course_form_records_booking_version_unique").on(
      table.bookingId,
      table.formVersionId,
    ),
    index("course_form_records_shop_booking_idx").on(table.shopId, table.bookingId),
    index("course_form_records_shop_person_idx").on(table.shopId, table.personId),
    index("course_form_records_signed_via_idx")
      .on(table.signedViaBookingId)
      .where(sql`${table.signedViaBookingId} is not null`),
    check(
      "course_form_records_signed_via_other_seat",
      sql`${table.signedViaBookingId} is null or ${table.signedViaBookingId} <> ${table.bookingId}`,
    ),
    check(
      "course_form_records_signature_method_known",
      sql`${table.signatureMethod} in ('typed_consent', 'in_person_attested', 'in_person_attested_namesake')`,
    ),
    // A paper copy names who recorded it; an online signature names nobody else.
    check(
      "course_form_records_paper_attributed",
      sql`(${table.signatureMethod} = 'typed_consent') = (${table.recordedByPersonId} is null)`,
    ),
    check(
      "course_form_records_signed_name_present",
      sql`${table.signedName} is not null or ${table.anonymizedAt} is not null`,
    ),
    // The guardian's signature is one act with four facts.
    check(
      "course_form_records_guardian_signature_whole",
      sql`(${table.guardianSignedAt} is null) = (${table.guardianConsentedAt} is null)
        and (${table.guardianSignedAt} is null) = (${table.guardianSignatureMethod} is null)
        and (${table.guardianSignedAt} is null) = (${table.guardianRelationship} is null)`,
    ),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.signedViaBookingId, bookings),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.anonymizedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.formId, courseForms),
    sameShopKey(table.shopId, table.formVersionId, courseFormVersions),
  ],
);

export type CourseForm = typeof courseForms.$inferSelect;
export type CourseFormVersion = typeof courseFormVersions.$inferSelect;
export type CourseFormRecord = typeof courseFormRecords.$inferSelect;
