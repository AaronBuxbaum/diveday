import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { RentableItemKind } from "@/lib/gear/rentals";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import type { CourseTemplateSnapshot } from "@/lib/training/course-template-sync";
import type {
  CourseFaq,
  CourseGalleryPhoto,
  CourseLearningMaterial,
  CourseScheduleDay,
} from "@/lib/training/courses";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { certificationLevel, peopleWithRemoved, shops } from "./core";

/**
 * The reusable instruction catalog; a session is a trip, sharing the operational spine.
 */
export const courses = pgTable(
  "courses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * `COLLATE "und-x-icu"` in the database, set by the baseline migration as Drizzle cannot say it
     * (`name-collation.test.ts`).
     */
    title: text("title").notNull(),
    agency: text("agency").notNull().default("padi"),
    /** Staff lists and pickers; not marketing copy. */
    description: text("description"),
    /**
     * Null for a shop-made course; the snapshot is the template merge's baseline.
     */
    sourceTemplateSlug: text("source_template_slug"),
    sourceTemplateVersion: integer("source_template_version"),
    sourceTemplateSnapshot: jsonb("source_template_snapshot").$type<CourseTemplateSnapshot>(),
    /**
     * Shop-scoped, so two shops can publish the same path.
     */
    slug: text("slug").notNull(),
    /**
     * The diver-facing page; render only (`src/lib/training/courses.ts`).
     */
    summary: text("summary"),
    overview: text("overview"),
    heroImageUrl: text("hero_image_url"),
    /** Falls back to "{title} — photo N" when blank. */
    heroImageAlt: text("hero_image_alt"),
    /**
     * One object per photo, so a photo and its caption never drift apart.
     */
    galleryPhotos: jsonb("gallery_photos").$type<CourseGalleryPhoto[]>().notNull().default([]),
    durationText: text("duration_text"),
    groupSizeText: text("group_size_text"),
    minimumAge: integer("minimum_age"),
    /** Never a substitute for the `minimum_certification_level` gate. */
    prerequisiteNote: text("prerequisite_note"),
    includes: jsonb("includes").$type<string[]>().notNull().default([]),
    excludes: jsonb("excludes").$type<string[]>().notNull().default([]),
    scheduleDays: jsonb("schedule_days").$type<CourseScheduleDay[]>().notNull().default([]),
    faqs: jsonb("faqs").$type<CourseFaq[]>().notNull().default([]),
    /**
     * **What a student works through before the first day** (ADR 20261008-course-learning-materials).
     * Shop content, never synced from a template; read through `readLearningMaterials` so only https
     * links reach a diver.
     */
    learningMaterials: jsonb("learning_materials")
      .$type<CourseLearningMaterial[]>()
      .notNull()
      .default([]),
    /**
     * Two additive amounts on one bill, so either line can be cleared or refunded alone.
     */
    priceCents: integer("price_cents"),
    eLearningPriceCents: integer("e_learning_price_cents"),
    privatePriceCents: integer("private_price_cents"),
    /**
     * Set by the agency, never edited here; null lets an uncertified participant enroll.
     */
    minimumCertificationLevel: certificationLevel("minimum_certification_level"),
    /**
     * **The rung this course leaves its students on**, or null; agency fact carried by template
     * updates (`COURSE_TEMPLATE_SYNC_FIELDS`), never edited.
     */
    certifiesLevel: certificationLevel("certifies_level"),
    /**
     * Hides the course and its public page; there is no draft state.
     */
    isActive: boolean("is_active").notNull().default(true),
    /**
     * A taster session, as DiveDay's catalog says (`COURSE_TEMPLATES`), never sniffed from the title
     * or edited here: it selects the tighter 2:1 in-water ratio.
     */
    isIntroCourse: boolean("is_intro_course").notNull().default(false),
    /**
     * Whether a diver may ask for nitrox on this course; `nitroxAvailableOn` composes it with the
     * shop's own fill offer. False for tasters and courses open to uncertified divers, who hold no card.
     */
    nitroxCompatible: boolean("nitrox_compatible").notNull().default(true),
    /**
     * **The rental kinds the course fee includes**, in catalog order; the booking form then rents
     * nothing and `/ready` asks sizes with no price.
     */
    includedRentalKinds: jsonb("included_rental_kinds")
      .$type<RentableItemKind[]>()
      .notNull()
      .default([]),
    /** Neither is a rental kind. */
    includedPersonalGear: jsonb("included_personal_gear")
      .$type<CoursePersonalGear[]>()
      .notNull()
      .default([]),
    /**
     * **The edit generation for the "somebody else changed this" refusal**, as on
     * `dive_sites.row_version`: a counter, never a timestamp, bumped by every writer of the prose.
     */
    rowVersion: integer("row_version").notNull().default(0),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("courses_shop_title_unique").on(table.shopId, table.title),
    // Prices reach Stripe line items; nothing else stops a negative one.
    check(
      "courses_price_nonnegative",
      sql`${table.priceCents} is null or ${table.priceCents} >= 0`,
    ),
    check(
      "courses_e_learning_price_nonnegative",
      sql`${table.eLearningPriceCents} is null or ${table.eLearningPriceCents} >= 0`,
    ),
    check(
      "courses_private_price_nonnegative",
      sql`${table.privatePriceCents} is null or ${table.privatePriceCents} >= 0`,
    ),
    uniqueIndex("courses_shop_slug_unique").on(table.shopId, table.slug),
    index("courses_shop_active_idx").on(table.shopId, table.isActive),
    // Leading-wildcard search needs a trigram index.
    index("courses_title_trgm_idx").using("gin", sql`${table.title} gin_trgm_ops`),
    uniqueIndex("courses_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **Which sessions of a course a student has completed** (ADR 20261120-course-session-progress),
 * by outline title. The shop's word, never agency evidence, and no gate reads it.
 */
export const courseSessionProgress = pgTable(
  "course_session_progress",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    courseId: uuid("course_id").notNull(),
    stepTitle: text("step_title").notNull(),
    doneAt: appNowTimestamp("done_at").notNull(),
    doneByPersonId: uuid("done_by_person_id").notNull(),
  },
  (t) => [
    uniqueIndex("course_session_progress_step_unique").on(
      t.shopId,
      t.personId,
      t.courseId,
      t.stepTitle,
    ),
    index("course_session_progress_course_idx").on(t.courseId),
    check("course_session_progress_step_named", sql`length(btrim(${t.stepTitle})) > 0`),
    sameShopKey(t.shopId, t.doneByPersonId, peopleWithRemoved),
    sameShopKey(t.shopId, t.personId, peopleWithRemoved, { onDelete: "cascade" }),
    sameShopKey(t.shopId, t.courseId, courses),
  ],
);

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
    /** Only an unused code is ever removed. */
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

export type Course = typeof courses.$inferSelect;
