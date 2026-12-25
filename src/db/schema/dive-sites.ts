import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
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
import { DIVE_SITE_DIFFICULTIES } from "@/lib/sites/dive-site-difficulty";
import { diveSiteLandmark } from "@/lib/sites/dive-site-landmark-shape";
import { routePoint } from "@/lib/sites/dive-site-route-shape";
import { diveSiteTemplateUndo } from "@/lib/sites/dive-site-template-sync";
import { SITE_FIT_TONES } from "@/lib/sites/diver-planning";
import { TIDE_PREFERENCES } from "@/lib/sites/tides";
import { appNowTimestamp, sameShopKey } from "./columns";
import { certificationLevel, diveSpecialty, peopleWithRemoved, shops } from "./core";
import { jsonOf, textList } from "./json";
import { requirementColumns } from "./requirement";

/**
 * The fit reading a briefing shows when the shop names one; `unknown` ("ask the crew") is a real
 * choice, not an absence.
 */
export const diveSiteFitTone = pgEnum("dive_site_fit_tone", SITE_FIT_TONES);

/**
 * When a site dives best; `any` is the default. Mirrors `TIDE_PREFERENCES` (`src/lib/sites/tides.ts`);
 * informs and gates nothing (ADR 20260907-noaa-tide-predictions).
 */
export const diveSiteTidePreference = pgEnum("dive_site_tide_preference", TIDE_PREFERENCES);

/**
 * How demanding a site is, as a code so the briefing prints a translated label.
 */
export const diveSiteDifficulty = pgEnum("dive_site_difficulty", DIVE_SITE_DIFFICULTIES);

/**
 * A reusable, evergreen briefing for one dive site; dated conditions stay on the trip.
 */
export const diveSites = pgTable(
  "dive_sites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    sourceTemplateId: uuid("source_template_id"),
    sourceTemplateVersion: integer("source_template_version"),
    /** For a one-time undo. */
    templateUpdateUndo: jsonOf("template_update_undo", diveSiteTemplateUndo),
    /**
     * `COLLATE "und-x-icu"` in the database, set by the baseline migration as Drizzle cannot say it
     * (`name-collation.test.ts`).
     */
    name: text("name").notNull(),
    /**
     * The public URL segment (`/s/<shop>/sites/molasses-reef`): derived once on create and never
     * rewritten, so a shared link never 404s (`src/lib/sites/dive-site-slug.ts`).
     */
    slug: text("slug").notNull(),
    description: text("description"),
    locationName: text("location_name"),
    /** Offshore point chosen by staff for the marine forecast. */
    forecastLatitude: doublePrecision("forecast_latitude"),
    forecastLongitude: doublePrecision("forecast_longitude"),
    /**
     * The NOAA CO-OPS station whose tide table this site reads; null says nothing about the tide
     * (ADR 20260907-noaa-tide-predictions).
     */
    tideStationId: text("tide_station_id"),
    /**
     * **The shop confirmed the station above, distance and all** (ADR 20260907-noaa-tide-predictions),
     * silencing the far-station prompt. Every writer of `tide_station_id` clears it, and it is read
     * by that one advisory sentence only.
     */
    tideStationConfirmed: boolean("tide_station_confirmed").notNull().default(false),
    tidePreference: diveSiteTidePreference("tide_preference").notNull().default("any"),
    satelliteImageUrl: text("satellite_image_url"),
    routeImageUrl: text("route_image_url"),
    imageUrls: jsonOf("image_urls", textList).notNull().default([]),
    marineLife: text("marine_life"),
    marineLifeDescription: text("marine_life_description"),
    conservationNote: text("conservation_note"),
    /** The briefing prints a translated label. */
    difficultyLevel: diveSiteDifficulty("difficulty_level"),
    /**
     * **Whether a snorkeler gets anything out of this site**; null is unsaid, never no. It only warns
     * on a departure with snorkeler seats, never refuses.
     */
    snorkelSuitable: boolean("snorkel_suitable"),
    /**
     * The shop's own words about depth, shown only where no depth is recorded.
     */
    depthRange: text("depth_range"),
    /**
     * The shallow end in metres, a float so feet round-trip. Advises, never gates; needs a deep end
     * and cannot sit below it.
     */
    depthMinMeters: doublePrecision("depth_min_meters"),
    /**
     * The deepest point in metres, compared against certification ceilings
     * (H-20260724-certification-levels-agency-rules). Advises, never gates: null is silence. A float
     * so 60 ft reads back as 60.
     */
    maxDepthMeters: doublePrecision("max_depth_meters"),
    /**
     * This site's own bottom time in minutes, overriding the shop's `bottom_time_minutes`; null uses
     * the shop's. Same bounds as `DOCK_DAY_LIMITS`, and never zero.
     */
    expectedBottomTimeMinutes: integer("expected_bottom_time_minutes"),
    currentNote: text("current_note"),
    divePlan: text("dive_plan"),
    /**
     * The fit reading above the facts table; null derives it (`siteFit`). A code, worded per reader;
     * the shop's own words go in `fit_note`.
     */
    fitTone: diveSiteFitTone("fit_tone"),
    /**
     * Replaces DiveDay's canned line under the label; null keeps it.
     */
    fitNote: text("fit_note"),
    /**
     * The heading over the field guide's tips; null uses DiveDay's.
     */
    fieldGuideTipsHeading: text("field_guide_tips_heading"),
    /**
     * What the crew points at underwater (`dive-site-landmarks.ts`).
     */
    landmarks: jsonOf("landmarks", z.array(diveSiteLandmark)).notNull().default([]),
    /**
     * The underwater route as percentages (0–100, top-left) of the satellite view at the forecast
     * point and `route_zoom`, never lat/long; the editor never pans, so the frame is reproducible.
     * Empty is no route (`src/lib/sites/dive-site-route.ts`).
     */
    routePoints: jsonOf("route_points", z.array(routePoint)).notNull().default([]),
    routeLabel: text("route_label"),
    routeNote: text("route_note"),
    /** The route must render at the zoom it was drawn at. */
    routeZoom: integer("route_zoom").notNull().default(16),
    /** Composed into every trip that visits it. */
    ...requirementColumns(),
    /** Archived briefings stay attached to historical trips but leave active pickers. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * **The edit generation for the "somebody else changed this" refusal**: the whole form posts, so
     * a mismatch is refused, never merged. A counter, not a timestamp: Postgres `now()` has
     * microseconds a JS `Date` truncates, and PGlite hides it. Every writer of this row's prose bumps
     * it (`editor-row-versions.postgres.test.ts`). A save with no version is allowed: anti-accident,
     * not tamper-proof.
     */
    rowVersion: integer("row_version").notNull().default(0),
    /**
     * **What the shop wants to remember about running this site.** Staff-only: absent from every
     * public reader (`dive-sites.test.ts` asserts it). The stamp moves only when the words change.
     */
    planningNote: text("planning_note"),
    planningNoteAt: timestamp("planning_note_at", { withTimezone: true }),
    planningNoteByPersonId: uuid("planning_note_by_person_id"),
    /**
     * **A site closed for a while** (glossary "Site closure"): an inclusive shop-local window and a
     * reason. Informs and never gates; one window per site.
     */
    closedFrom: date("closed_from"),
    closedUntil: date("closed_until"),
    closureReason: text("closure_reason"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("dive_sites_shop_name_unique").on(table.shopId, table.name),
    // Live rows only, so a re-created site gets its URL back (ADR 20260820-every-delete-is-soft).
    uniqueIndex("dive_sites_shop_slug_key")
      .on(table.shopId, table.slug)
      .where(sql`${table.deletedAt} is null`),
    // All three or none.
    check(
      "dive_sites_planning_note_attributed",
      sql`(${table.planningNote} is null) = (${table.planningNoteAt} is null)
        and (${table.planningNoteAt} is null) = (${table.planningNoteByPersonId} is null)`,
    ),
    check(
      "dive_sites_planning_note_not_blank",
      sql`${table.planningNote} is null or length(btrim(${table.planningNote})) > 0`,
    ),
    // Null or a real duration, never zero.
    check(
      "dive_sites_depth_range_ordered",
      sql`${table.depthMinMeters} is null
        or (${table.depthMinMeters} >= 0
          and ${table.maxDepthMeters} is not null
          and ${table.depthMinMeters} <= ${table.maxDepthMeters})`,
    ),
    check(
      "dive_sites_closure_window",
      sql`(${table.closedFrom} is null) = (${table.closedUntil} is null)
        and (${table.closedFrom} is null or ${table.closedFrom} <= ${table.closedUntil})`,
    ),
    check(
      "dive_sites_closure_reason",
      sql`${table.closureReason} is null
        or (${table.closedFrom} is not null and char_length(${table.closureReason}) between 1 and 120)`,
    ),
    check(
      "dive_sites_expected_bottom_time_positive",
      sql`${table.expectedBottomTimeMinutes} is null or ${table.expectedBottomTimeMinutes} > 0`,
    ),
    // Leading-wildcard search needs a trigram index.
    index("dive_sites_name_trgm_idx").using("gin", sql`${table.name} gin_trgm_ops`),
    index("dive_sites_location_trgm_idx").using("gin", sql`${table.locationName} gin_trgm_ops`),
    sameShopKey(table.shopId, table.planningNoteByPersonId, peopleWithRemoved),
    uniqueIndex("dive_sites_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** DiveDay's common-site catalog; shops copy a published version. */
export const globalDiveSites = pgTable("global_dive_sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  currentVersion: integer("current_version").notNull(),
  createdAt: appNowTimestamp("created_at").notNull(),
});

/**
 * A whole briefing, so a shop can take a template without finishing it by hand. `creatureSlugs`
 * names catalog rows; the import copies their words onto the shop's rows.
 */
const globalDiveSiteBriefing = z.strictObject({
  name: z.string(),
  description: z.string().optional(),
  locationName: z.string().optional(),
  forecastLatitude: z.number().optional(),
  forecastLongitude: z.number().optional(),
  satelliteImageUrl: z.string().optional(),
  routeImageUrl: z.string().optional(),
  imageUrls: z.array(z.string()).optional(),
  marineLife: z.string().optional(),
  marineLifeDescription: z.string().optional(),
  conservationNote: z.string().optional(),
  difficultyLevel: z.enum(diveSiteDifficulty.enumValues).optional(),
  /** Absent when the template does not know. */
  snorkelSuitable: z.boolean().optional(),
  /** Absent on newer published versions. */
  depthRange: z.string().optional(),
  depthMinMeters: z.number().optional(),
  maxDepthMeters: z.number().optional(),
  expectedBottomTimeMinutes: z.number().optional(),
  currentNote: z.string().optional(),
  divePlan: z.string().optional(),
  fitTone: z.enum(diveSiteFitTone.enumValues).optional(),
  fitNote: z.string().optional(),
  fieldGuideTipsHeading: z.string().optional(),
  landmarks: z.array(diveSiteLandmark).optional(),
  /** Resolved to the shop's own field-guide rows at import. */
  creatureSlugs: z.array(z.string()).optional(),
  minimumCertificationLevel: z.enum(certificationLevel.enumValues).optional(),
  requiredSpecialties: z.array(z.enum(diveSpecialty.enumValues)).optional(),
  requiresNitrox: z.boolean().optional(),
});
export type GlobalDiveSiteBriefing = z.infer<typeof globalDiveSiteBriefing>;

/** Immutable published snapshots. */
export const globalDiveSiteVersions = pgTable(
  "global_dive_site_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    globalDiveSiteId: uuid("global_dive_site_id")
      .notNull()
      .references(() => globalDiveSites.id),
    version: integer("version").notNull(),
    briefing: jsonOf("briefing", globalDiveSiteBriefing).notNull(),
    publishedAt: appNowTimestamp("published_at").notNull(),
  },
  (table) => [
    uniqueIndex("global_dive_site_versions_unique").on(table.globalDiveSiteId, table.version),
  ],
);

/**
 * Which catalog species a site's field guide shows, in order. A row is a slug and a position;
 * the words resolve per reader's locale (ADR 20260813-marine-life-is-diveday-copy).
 */
export const diveSiteCreatures = pgTable(
  "dive_site_creatures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    diveSiteId: uuid("dive_site_id").notNull(),
    /**
     * A `MARINE_LIFE_CATALOG` slug. Nullable only for old shop-typed rows, which readers skip.
     */
    catalogSlug: text("catalog_slug"),
    /**
     * So a briefing's field guide keeps a stable order.
     */
    position: integer("position").notNull().default(0),
  },
  (table) => [
    index("dive_site_creatures_site_idx").on(table.diveSiteId),
    sameShopKey(table.shopId, table.diveSiteId, diveSites),
  ],
);

/**
 * A shop asking DiveDay for a species the catalog lacks (ADR 20260813-marine-life-is-diveday-copy).
 * Nothing renders from here; append-only and undeduplicated, as the count is the signal.
 */
export const marineLifeRequests = pgTable(
  "marine_life_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** Who to ask what they meant. */
    requestedByPersonId: uuid("requested_by_person_id").notNull(),
    /**
     * Verbatim and trimmed, deliberately free text.
     */
    query: text("query").notNull(),
    diveSiteId: uuid("dive_site_id").references(() => diveSites.id, { onDelete: "set null" }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("marine_life_requests_created_idx").on(table.createdAt),
    sameShopKey(table.shopId, table.requestedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.diveSiteId, diveSites),
  ],
);

export type DiveSiteFitTone = (typeof diveSiteFitTone.enumValues)[number];
