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
 * **Course forms** (ADR 20261008-course-forms): the documents a course asks
 * each student to sign on top of the shop's one release — an agency's
 * liability release for that course, a safe-diving-practices statement. The
 * shop pastes its own words; DiveDay ships none of an agency's text and never
 * fetches it (H-20261007-request-supported-c-card).
 *
 * Four tables, because the four facts move at different speeds: a form is an
 * identity the course points at; its words are versioned by insertion, never
 * by mutation, like `waiver_templates`; a course's list of required forms is
 * edited from the course editor; and a signature is immutable evidence that
 * snapshots the words it was given against.
 */

/**
 * A form's identity. Holds no words: the words are `course_form_versions`, so
 * a course requiring "the liability release" keeps requiring it across every
 * edit, and a signed record keeps the exact text it was signed against.
 */
export const courseForms = pgTable(
  "course_forms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * The form is a medical statement (signature only; no answers are screened). Such a form keeps blocking boarding
     * whatever `COURSE_FORMS_BLOCK_BOARDING` says (ADR 20261008-course-forms): the dive medical
     * always blocks, so a questionnaire a shop
     * pasted into a course form must not become a warning when the switch is
     * off. Set by an owner or manager on the form; a property of the identity,
     * so changing it asks no student to sign again.
     */
    medicalScreening: boolean("medical_screening").notNull().default(false),
    /** Soft delete (ADR 20260820-every-delete-is-soft). A deleted form is required by no course. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("course_forms_shop_live_idx").on(table.shopId).where(sql`${table.deletedAt} is null`),
    uniqueIndex("course_forms_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * One version of a form's words. Inserted on every edit that changes the title
 * or the body; never updated. The highest `version` for a form is its current
 * text, and only a signature against the current version satisfies the course
 * (`src/lib/training/course-forms.ts`): a student who signed different words has not
 * agreed to these.
 */
export const courseFormVersions = pgTable(
  "course_form_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    formId: uuid("form_id")
      .notNull()
      .references(() => courseForms.id),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** The staff member who wrote this version. */
    createdByPersonId: uuid("created_by_person_id").references(() => peopleWithRemoved.id),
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
 * A course asking every student enrolled on its sessions to sign a form, in
 * the order the shop listed them, or only those at or under an age. Soft-deleted when the course stops asking,
 * so the list a course once had is still on record.
 */
export const courseFormRequirements = pgTable(
  "course_form_requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    courseId: uuid("course_id")
      .notNull()
      .references(() => courses.id),
    formId: uuid("form_id")
      .notNull()
      .references(() => courseForms.id),
    position: integer("position").notNull(),
    /**
     * Asked only of a student this age or younger on the session's first day,
     * in the shop's zone: PADI's Youth Diving acknowledgment
     * (10615) is for 10- and 11-year-olds. Null asks every student.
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
 * **One student's signature on one version of one form, for one enrollment.**
 *
 * Per booking, not per person: a form is about the course the student is on,
 * and the shop's own release is the document that carries forward (ADR
 * 20261008-course-forms). Immutable once written — the title, version and body
 * are snapshots, so a later edit to the form never alters what was signed.
 * Two writers update a record, and neither touches what the student signed:
 * erasure (`src/features/records/anonymize/`), which strips the names and keeps the fact,
 * and a guardian completing a minor's signature that has none (the guardian
 * columns, filled once where they are null, never overwritten).
 *
 * `signature_method` is the same vocabulary as `waiver_records`
 * (`src/lib/waivers/signatures.ts`): `typed_consent` when the student signed on their
 * own link, `in_person_attested` when a staffer recorded a paper copy — and
 * then `recorded_by_person_id` names who.
 *
 * The guardian columns are the waiver's own guardian block, minus the email:
 * a minor's form is co-signed by a parent or legal guardian on the same page
 * (ADR 20260907-guardian-co-signature), and a form has no copy to send them.
 */
export const courseFormRecords = pgTable(
  "course_form_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    formId: uuid("form_id")
      .notNull()
      .references(() => courseForms.id),
    formVersionId: uuid("form_version_id")
      .notNull()
      .references(() => courseFormVersions.id),
    formTitle: text("form_title").notNull(),
    formVersion: integer("form_version").notNull(),
    /** The words signed, with `{shopName}`, `{courseTitle}` and `{instructorNames}` filled in. */
    formBody: text("form_body").notNull(),
    /**
     * The course, the session and its instructors as they stood at signing —
     * what the form's placeholders were filled with, kept beside the words so
     * a renamed course or a changed crew never rewrites what was agreed to.
     */
    courseTitle: text("course_title").notNull(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id),
    /**
     * **The seat whose link or row the form was signed from**, when it is not
     * the enrollment's own: a charter seat carrying a training mark. The record is still the
     * enrollment's (`booking_id`); this keeps
     * which door it came through, for the shop's export and an audit. Null on
     * a signature made on the course seat itself. Outside the integrity seal,
     * whose field set is fixed by version.
     */
    signedViaBookingId: uuid("signed_via_booking_id").references(() => bookings.id),
    instructorNames: text("instructor_names").notNull(),
    /**
     * The date written on a paper copy, when the staffer recording it gave one.
     * Whether the student was a minor is measured on this day rather than the
     * day it was recorded. Null on every online signature.
     */
    paperSignedOn: date("paper_signed_on"),
    /** Null only after erasure (`anonymized_at`), which keeps the fact and drops the name. */
    signedName: text("signed_name"),
    signatureMethod: text("signature_method").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").references(() => peopleWithRemoved.id),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
    guardianName: text("guardian_name"),
    guardianRelationship: text("guardian_relationship"),
    guardianSignatureMethod: text("guardian_signature_method"),
    guardianConsentedAt: timestamp("guardian_consented_at", { withTimezone: true }),
    guardianSignedAt: timestamp("guardian_signed_at", { withTimezone: true }),
    /** Set when erasure stripped the names (ADR 20260802-diver-data-erasure). */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    anonymizedByPersonId: uuid("anonymized_by_person_id").references(() => peopleWithRemoved.id),
    /**
     * **The integrity seal over the signed evidence**, the
     * release's own (`waiver_records.integrity_hash`): an HMAC over the words,
     * the form version, the booking, who signed, how and when, and a
     * guardian's co-signature, so an edit made afterwards by anyone with
     * database access reads as `invalid` rather than as what was signed
     * (`src/lib/training/course-form-integrity.ts`). Version 1 is the record as signed;
     * version 2 is the record after erasure, sealed over what survives it plus
     * who erased it and when. Written in the transaction that writes the
     * evidence, and checked on export (`integrity_check` in
     * `course_form_records.csv`).
     */
    integrityHash: text("integrity_hash"),
    integrityVersion: integer("integrity_version"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // A seal is a hash and the field set it is over, never one without the other.
    check(
      "course_form_records_integrity_whole",
      sql`(${table.integrityHash} is null) = (${table.integrityVersion} is null)`,
    ),
    // One signature per enrollment per version: a double submit, or a paper
    // copy recorded while the student signs online, settles on the first.
    uniqueIndex("course_form_records_booking_version_unique").on(
      table.bookingId,
      table.formVersionId,
    ),
    index("course_form_records_shop_booking_idx").on(table.shopId, table.bookingId),
    index("course_form_records_shop_person_idx").on(table.shopId, table.personId),
    // The foreign key's probe when a booking is deleted.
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
    // A paper copy names the staffer who recorded it; a student's own
    // signature names nobody else.
    check(
      "course_form_records_paper_attributed",
      sql`(${table.signatureMethod} = 'typed_consent') = (${table.recordedByPersonId} is null)`,
    ),
    // A live record says who signed; only erasure takes the name.
    check(
      "course_form_records_signed_name_present",
      sql`${table.signedName} is not null or ${table.anonymizedAt} is not null`,
    ),
    // The guardian's signature is one act with four facts, as on the release.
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
