import { isNull, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { ALL_ROLES } from "@/lib/accounts/authz";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import {
  CERTIFICATION_AGENCIES,
  DIVE_SPECIALTIES,
} from "@/lib/certifications/certification-options";
import { NITROX_FILL_METHODS } from "@/lib/gear/nitrox-fill";
import { rentalPricingShape } from "@/lib/gear/rental-pricing-shape";
import { DEFAULT_SHOP_RENTAL_ITEMS } from "@/lib/gear/rentals";
import { DESK_PAYMENTS } from "@/lib/money/desk-payment";
import { passThroughFeeShape } from "@/lib/money/pass-through-fee";
import { COMMON_SPOKEN_LANGUAGES } from "@/lib/people/spoken-languages";
import { publicStaffProfileSchema } from "@/lib/public-site/public-staff-profile";
import { emergencyReferenceShape } from "@/lib/safety/emergency-reference-shape";
import { DEPTH_UNITS } from "@/lib/sites/depth-units";
import { TEMPERATURE_UNITS } from "@/lib/sites/temperature-units";
import { tripDefaultsShape } from "@/lib/trips/trip-defaults";
import { appNowTimestamp, sameShopKey } from "./columns";
import { currencyCode } from "./currency";
import { emailCheck } from "./email-check";
import { jsonOf, textList } from "./json";

/** Which diver medical questionnaire a shop presents. */
export const medicalJurisdiction = pgEnum("medical_jurisdiction", ["rstc", "uk"]);

/** How a shop reads depth; storage stays metres. */
export const depthUnit = pgEnum("depth_unit", DEPTH_UNITS);

/**
 * The display faces a shop may choose for its storefront headings (ADR 20260901-diveday-reimagined);
 * a closed list so the storefront can load the face. Null wears Geist.
 */
export const brandDisplayFont = pgEnum("brand_display_font", [
  "bricolage_grotesque",
  "outfit",
  "sora",
  "playfair_display",
  "archivo_black",
  "lora",
]);

/**
 * How a shop reads water temperature; storage stays Celsius.
 */
export const temperatureUnit = pgEnum("temperature_unit", TEMPERATURE_UNITS);

export const deskPayment = pgEnum("desk_payment", DESK_PAYMENTS);

/** For the counter's O2-clean warning. */
export const nitroxFillMethod = pgEnum("nitrox_fill_method", NITROX_FILL_METHODS);

export const shops = pgTable(
  "shops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Monotone shop-wide invalidation epoch for offline roll-call note text. */
    offlineErasureEpoch: integer("offline_erasure_epoch").notNull().default(0),
    slug: text("slug").notNull().unique(),
    /** IANA timezone of the physical shop; all schedule display uses it. */
    timezone: text("timezone").notNull(),
    /** BCP 47 locale for public and capability-page copy. */
    defaultLocale: text("default_locale").notNull().default("en-US"),
    /**
     * ISO 4217, lowercase: the one currency this shop displays and charges (ADR 20260731-shop-currency).
     * `*_cents` columns hold its minor unit, which is not always 1/100 (JPY stores whole yen).
     * `shop_stripe_accounts.default_currency` is advisory.
     */
    currency: currencyCode("currency").notNull().default("usd"),
    tripDefaults: jsonOf("trip_defaults", tripDefaultsShape),
    taxEnabled: boolean("tax_enabled").notNull().default(false),
    /** The shop's own answer; null follows its country (`shopPricesIncludeTax`). */
    pricesIncludeTax: boolean("prices_include_tax"),
    /** Conservation/park fee passed through per diver. */
    passThroughFee: jsonOf("pass_through_fee", passThroughFeeShape.nullable()).default(null),
    jurisdiction: medicalJurisdiction("jurisdiction").notNull().default("rstc"),
    /**
     * Display and entry only; `dive_sites.max_depth_meters` is always metres.
     */
    depthUnit: depthUnit("depth_unit").notNull().default("meters"),
    /** It never changes boarding readiness. */
    requireAdultBuddyForTeens: boolean("require_adult_buddy_for_teens").notNull().default(false),
    /**
     * Display and entry only: `trips.water_temperature_c` is always Celsius.
     */
    temperatureUnit: temperatureUnit("temperature_unit").notNull().default("celsius"),
    /**
     * Off hides Boats and the `boat` mode; it never rewrites departures on the board.
     */
    hasBoatDiving: boolean("has_boat_diving").notNull().default(true),
    hasShoreDiving: boolean("has_shore_diving").notNull().default(false),
    hasPoolDiving: boolean("has_pool_diving").notNull().default(false),
    /**
     * Target divers per divemaster (`5` is "5:1") for every dive; it binds nothing
     * (ADR 20260820-shop-divemaster-ratio).
     */
    diversPerDivemaster: integer("divers_per_divemaster").notNull().default(6),
    /**
     * **Whether the shop plans its crew in DiveDay** (ADR 20261005-crew-schedule-is-a-setting). Off
     * never loosens a safety cap: the agency training ratio still refuses course seats.
     */
    crewScheduleEnabled: boolean("crew_schedule_enabled").notNull().default(true),
    /**
     * Whether a crew member's own days off wait for an owner or manager; theirs are never held.
     */
    timeOffApprovalEnabled: boolean("time_off_approval_enabled").notNull().default(true),
    /**
     * **Optional features a shop can switch off** (ADR 20261005-optional-shop-features): off hides,
     * deletes nothing (`src/lib/shop-setup/shop-features.ts`).
     */
    walletPassesEnabled: boolean("wallet_passes_enabled").notNull().default(true),
    reviewsEnabled: boolean("reviews_enabled").notNull().default(true),
    conservationEnabled: boolean("conservation_enabled").notNull().default(true),
    coursePulseEnabled: boolean("course_pulse_enabled").notNull().default(true),
    dateRequestsEnabled: boolean("date_requests_enabled").notNull().default(true),
    lastMinuteListEnabled: boolean("last_minute_list_enabled").notNull().default(true),
    tipsEnabled: boolean("tips_enabled").notNull().default(true),
    /** Counts only, never money. */
    publicYearEnabled: boolean("public_year_enabled").notNull().default(true),
    /**
     * **PADI checks (beta)**, run by the DiveDay extension in a staffer's signed-in browser
     * (H-20261014-padi-divechek, H-20261008-padi-elearning-check).
     */
    padiChecksEnabled: boolean("padi_checks_enabled").notNull().default(true),
    /** Claude's assists (ADR 20261018-claude-assists); every feature works without them. */
    claudeSuggestionsEnabled: boolean("claude_suggestions_enabled").notNull().default(true),
    /** Off, the crew approves each `recap` assist. */
    recapAssistAutoApprove: boolean("recap_assist_auto_approve").notNull().default(true),
    lostFoundEnabled: boolean("lost_found_enabled").notNull().default(true),
    /** Off hides work orders; the fleet's service clocks stay, because they are safety. */
    workOrdersEnabled: boolean("work_orders_enabled").notNull().default(true),
    /** Off, no code redeems; a last-minute deal's code still does while that list is on. */
    promoCodesEnabled: boolean("promo_codes_enabled").notNull().default(true),
    /** Off stops selling only: a balance already paid for still redeems. */
    divePackagesEnabled: boolean("dive_packages_enabled").notNull().default(true),
    checkoutRecoveryEnabled: boolean("checkout_recovery_enabled").notNull().default(true),
    buddyLinksEnabled: boolean("buddy_links_enabled").notNull().default(true),
    /**
     * **Buddy credit** in minor units, earned once a referred friend has dived
     * (ADR 20261125-buddy-referral-trip-credit). Zero earns none.
     */
    buddyCreditCents: integer("buddy_credit_cents").notNull().default(0),
    /** Membership never controls presence or readiness. */
    buddyTeamsEnabled: boolean("buddy_teams_enabled").notNull().default(true),
    /** Roll call and head count never change with it. */
    sightingsEnabled: boolean("sightings_enabled").notNull().default(true),
    /** Off takes no upload; existing photos stay visible to staff so one can be taken down. */
    diverPhotosEnabled: boolean("diver_photos_enabled").notNull().default(true),
    selfRegistrationEnabled: boolean("self_registration_enabled").notNull().default(true),
    /**
     * Off, nobody new joins and the list sends nothing; divers already waiting stay.
     */
    waitlistEnabled: boolean("waitlist_enabled").notNull().default(true),
    pastDiverInvitesEnabled: boolean("past_diver_invites_enabled").notNull().default(true),
    helpRequestsEnabled: boolean("help_requests_enabled").notNull().default(true),
    partnerLinksEnabled: boolean("partner_links_enabled").notNull().default(true),
    weekOutReminderEnabled: boolean("week_out_reminder_enabled").notNull().default(true),
    /** Off by default: it mails a personal inbox. */
    seatSoldAlertsEnabled: boolean("seat_sold_alerts_enabled").notNull().default(false),
    safetyRecordEnabled: boolean("safety_record_enabled").notNull().default(false),
    /** Offered only while date requests are on and the shop runs boats. */
    privateChartersEnabled: boolean("private_charters_enabled").notNull().default(true),
    publicStaffProfilesEnabled: boolean("public_staff_profiles_enabled").notNull().default(true),
    computerDivesEnabled: boolean("computer_dives_enabled").notNull().default(true),
    coursesEnabled: boolean("courses_enabled").notNull().default(true),
    embedsEnabled: boolean("embeds_enabled").notNull().default(true),
    /**
     * The instant the last seat-sold alert pass covered, so each hour batches exactly once.
     */
    seatSoldAlertedThrough: timestamp("seat_sold_alerted_through", { withTimezone: true }),
    /**
     * **Marine forecast** on a public trip page until the crew writes a read.
     */
    publicConditionsEnabled: boolean("public_conditions_enabled").notNull().default(true),
    morningReportEnabled: boolean("morning_report_enabled").notNull().default(false),
    fieldGuideEnabled: boolean("field_guide_enabled").notNull().default(true),
    /** Published front-desk address. */
    contactEmail: text("contact_email"),
    /**
     * When the shop proved it controls `contactEmail` (ADR 20260902-sender-standards-for-ses);
     * only a confirmed address becomes `Reply-To`. Any change clears it.
     */
    contactEmailConfirmedAt: timestamp("contact_email_confirmed_at", { withTimezone: true }),
    /**
     * The token in `reply+<token>@<inbound domain>`, the `Reply-To` on shop mail
     * (ADR 20260907-two-way-inbox). Unguessable; attribution is by the token alone.
     */
    inboundEmailToken: uuid("inbound_email_token").notNull().defaultRandom(),
    contactPhone: text("contact_phone"),
    /** None set skips the review ask (ADR 20260726-post-trip-review-request). */
    reviewUrl: text("review_url"),
    /** Each part optional; `addressCountry` is ISO 3166-1 alpha-2. */
    addressStreet: text("address_street"),
    addressLocality: text("address_locality"),
    addressRegion: text("address_region"),
    addressPostalCode: text("address_postal_code"),
    addressCountry: text("address_country"),
    packingList: jsonOf("packing_list", textList)
      .notNull()
      .default(["Swimsuit and towel", "Reef-safe sun protection"]),
    /** A flag, not a `packing_list` line, so a try-dive student can go without (`packsLogbook`). */
    packingLogbook: boolean("packing_logbook").notNull().default(true),
    /**
     * What a diver may pick, and whether nitrox can be requested at all (`shopOffersNitrox`).
     */
    rentalItems: jsonOf("rental_items", textList)
      .notNull()
      .default([...DEFAULT_SHOP_RENTAL_ITEMS]),
    /** Minor units; unpriced reads "ask the shop". */
    rentalPricing: jsonOf("rental_pricing", rentalPricingShape)
      .notNull()
      .default({ setCents: null, perItemCents: {}, nitroxCents: null }),
    /**
     * Printed on every rental ticket (ADR 20260815-minimal-gear-register). Never a liability release.
     */
    rentalTerms: text("rental_terms"),
    /** What the `inbox-draft` assist may quote; never a diver's details. */
    replyNotes: text("reply_notes"),
    /** Months between customer regulator services; the fleet keeps its own clocks. */
    customerRegulatorServiceMonths: integer("customer_regulator_service_months")
      .notNull()
      .default(12),
    /**
     * Advisory, for the O2-clean warning; blending is the default so an unset shop warns on every fill.
     */
    nitroxFillMethod: nitroxFillMethod("nitrox_fill_method").notNull().default("blending"),
    /**
     * **The numbers a crew reaches for during, not after**, carried in the encrypted offline
     * snapshot. DiveDay ships no values: a default would be a confidently wrong number.
     */
    emergencyReference: jsonOf("emergency_reference", emergencyReferenceShape)
      .notNull()
      .default({ lines: [], vessel: "", shoreContact: "", plan: "" }),
    /**
     * **The shore contact's address for a stale roll call** (H-20261014-stale-roll-call-recipients),
     * stored only with consent. No FK on the person: `shops -> people` would cycle the demo cascade.
     */
    shoreAlertEmail: text("shore_alert_email"),
    shoreAlertConsentAt: timestamp("shore_alert_consent_at", { withTimezone: true }),
    shoreAlertConsentByPersonId: uuid("shore_alert_consent_by_person_id"),
    /**
     * Nothing is sent before it is set (H-20261014-stale-roll-call-recipients); any address change
     * clears it.
     */
    shoreAlertConfirmedAt: timestamp("shore_alert_confirmed_at", { withTimezone: true }),
    /**
     * The month-end email's address (ADR 20261016-bookkeeper-month-end-email).
     * `bookkeeper_sent_month` is the claim, so two passes cannot send one month.
     */
    bookkeeperEmail: text("bookkeeper_email"),
    bookkeeperEmailSetAt: timestamp("bookkeeper_email_set_at", { withTimezone: true }),
    bookkeeperEmailSetByPersonId: uuid("bookkeeper_email_set_by_person_id"),
    bookkeeperSentMonth: text("bookkeeper_sent_month"),
    /**
     * No file leaves until it is set. Any address change clears all three columns.
     */
    bookkeeperConfirmedAt: timestamp("bookkeeper_confirmed_at", { withTimezone: true }),
    bookkeeperConfirmTokenHash: text("bookkeeper_confirm_token_hash"),
    bookkeeperConfirmExpiresAt: timestamp("bookkeeper_confirm_expires_at", {
      withTimezone: true,
    }),
    /** Informs only: the pass keeps sending. */
    bookkeeperBouncedAt: timestamp("bookkeeper_bounced_at", { withTimezone: true }),
    /**
     * While flagged and not cleared, mail leaves as plain "DiveDay". Never blocks sending.
     */
    nameFlaggedAt: timestamp("name_flagged_at", { withTimezone: true }),
    nameClearedAt: timestamp("name_cleared_at", { withTimezone: true }),
    dockCallMinutes: integer("dock_call_minutes").notNull().default(30),
    offersHotelPickup: boolean("offers_hotel_pickup").notNull().default(true),
    /** Null adds nothing to "due at the shop". */
    deskPayment: deskPayment("desk_payment"),
    /**
     * Dock-day rhythm in minutes. Zero takes the beat out of the day, except
     * `bottom_time_minutes`, floored above zero.
     */
    gearSetupMinutes: integer("gear_setup_minutes").notNull().default(0),
    briefingMinutes: integer("briefing_minutes").notNull().default(15),
    boatRideMinutes: integer("boat_ride_minutes").notNull().default(20),
    bottomTimeMinutes: integer("bottom_time_minutes").notNull().default(45),
    surfaceIntervalMinutes: integer("surface_interval_minutes").notNull().default(60),
    /**
     * Advice on the Move panel only, never a refusal (H-20260916-may-one-hull-carry). Zero turns it off.
     */
    minTurnaroundMinutes: integer("min_turnaround_minutes").notNull().default(30),
    /**
     * Minutes before the divers' dock call the crew are asked to arrive
     * (H-20261022-crew-arrive-before-divers); null means the divers' time.
     */
    crewLeadMinutes: integer("crew_lead_minutes").default(30),
    /**
     * Month and day; `seasonStartInstant` picks the year. February caps at 28.
     */
    seasonStartMonth: integer("season_start_month").notNull().default(1),
    seasonStartDay: integer("season_start_day").notNull().default(1),
    /** Shop-local date; a passed date says nothing. */
    reopensOn: text("reopens_on"),
    /**
     * **When somebody is at the desk**, in minutes after shop-local midnight, closes exclusive.
     */
    deskOpensMinute: integer("desk_opens_minute").notNull().default(480),
    deskClosesMinute: integer("desk_closes_minute").notNull().default(1080),
    /** The default is a guess, not a promise, so the footer prints hours only once set. */
    deskHoursConfirmedAt: timestamp("desk_hours_confirmed_at", { withTimezone: true }),
    /**
     * Onboarding derives units from the timezone; the setup checklist asks until saved.
     */
    unitsConfirmedAt: timestamp("units_confirmed_at", { withTimezone: true }),
    isDemo: boolean("is_demo").notNull().default(false),
    /** On the shop, as a demo visitor switches accounts inside one shop. */
    demoStartsDismissedAt: timestamp("demo_starts_dismissed_at", { withTimezone: true }),
    /** The shop's, not an account's. */
    setupHiddenAt: timestamp("setup_hidden_at", { withTimezone: true }),
    /** Set: noindex and out of the sitemap (ADR 20260813-search-listing-is-a-choice). */
    searchListingOptOutAt: timestamp("search_listing_opt_out_at", { withTimezone: true }),
    noticeText: text("notice_text"),
    storefrontLeads: text("storefront_leads").notNull().default("schedule"),
    /**
     * Plain ids, not FKs: read through the live public scope, a gone pick stops showing.
     */
    pickTripId: uuid("pick_trip_id"),
    pickCourseId: uuid("pick_course_id"),
    welcomeText: text("welcome_text"),
    welcomeSigner: text("welcome_signer"),
    tagline: text("tagline"),
    description: text("description"),
    logoUrl: text("logo_url"),
    /**
     * The shop's brand over DiveDay's tokens (ADR 20260901-diveday-reimagined); every shade is
     * derived from `brand_color`.
     */
    brandColor: text("brand_color"),
    brandDisplayFont: brandDisplayFont("brand_display_font"),
    brandHeroImageUrl: text("brand_hero_image_url"),
    brandHeroImageAlt: text("brand_hero_image_alt"),
    /** First-party URLs only; decorative. */
    shopfrontPhotoUrls: jsonOf("shopfront_photo_urls", textList).notNull().default([]),
    establishedYear: integer("established_year"),
    /**
     * `BRAND_BADGE_CODES` codes, never words (H-20261123-badge-logos-shipped); shop claims.
     */
    brandBadges: jsonOf("brand_badges", textList).notNull().default([]),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("shops_id_currency_unique").on(table.id, table.currency),
    uniqueIndex("shops_inbound_email_token_unique").on(table.inboundEmailToken),
    uniqueIndex("shops_bookkeeper_confirm_token_hash_unique").on(table.bookkeeperConfirmTokenHash),
    // Leading-wildcard search needs a trigram index.
    index("shops_name_trgm_idx").using("gin", sql`${table.name} gin_trgm_ops`),
    index("shops_address_locality_trgm_idx").using(
      "gin",
      sql`${table.addressLocality} gin_trgm_ops`,
    ),
    emailCheck("shops_contact_email_canonical", table.contactEmail),
    emailCheck("shops_shore_alert_email_canonical", table.shoreAlertEmail),
    emailCheck("shops_bookkeeper_email_canonical", table.bookkeeperEmail),
    check("shops_one_pick", sql`${table.pickTripId} is null or ${table.pickCourseId} is null`),
    check("shops_storefront_leads_known", sql`${table.storefrontLeads} in ('schedule', 'courses')`),
    check("shops_dock_call_minutes_nonnegative", sql`${table.dockCallMinutes} >= 0`),
    check("shops_buddy_credit_cents_range", sql`${table.buddyCreditCents} between 0 and 1000000`),
    check("shops_offline_erasure_epoch_nonnegative", sql`${table.offlineErasureEpoch} >= 0`),
    // H-20261014-stale-roll-call-recipients: an address DiveDay sends to exists only with its recorded consent.
    check(
      "shops_shore_alert_consent",
      sql`(${table.shoreAlertEmail} is null and ${table.shoreAlertConsentAt} is null
        and ${table.shoreAlertConsentByPersonId} is null)
        or (${table.shoreAlertEmail} is not null and ${table.shoreAlertConsentAt} is not null
        and ${table.shoreAlertConsentByPersonId} is not null)`,
    ),
    check(
      "shops_bookkeeper_email_provenance",
      sql`(${table.bookkeeperEmail} is null and ${table.bookkeeperEmailSetAt} is null
        and ${table.bookkeeperEmailSetByPersonId} is null)
        or (${table.bookkeeperEmail} is not null and ${table.bookkeeperEmailSetAt} is not null
        and ${table.bookkeeperEmailSetByPersonId} is not null)`,
    ),
    check(
      "shops_bookkeeper_confirmation_has_address",
      sql`${table.bookkeeperEmail} is not null
        or (${table.bookkeeperConfirmedAt} is null and ${table.bookkeeperConfirmTokenHash} is null)`,
    ),
    check(
      "shops_bookkeeper_bounce_has_address",
      sql`${table.bookkeeperEmail} is not null or ${table.bookkeeperBouncedAt} is null`,
    ),
    check(
      "shops_bookkeeper_confirm_token_expiry",
      sql`(${table.bookkeeperConfirmTokenHash} is null) = (${table.bookkeeperConfirmExpiresAt} is null)`,
    ),
    check(
      "shops_bookkeeper_sent_month_shape",
      sql`${table.bookkeeperSentMonth} is null or ${table.bookkeeperSentMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
    check(
      "shops_shore_alert_confirmed_has_address",
      sql`${table.shoreAlertConfirmedAt} is null or ${table.shoreAlertEmail} is not null`,
    ),
    check(
      "shops_customer_regulator_service_months_choice",
      sql`${table.customerRegulatorServiceMonths} in (12, 24)`,
    ),
    // Same window as `parseDeskHours`.
    check(
      "shops_desk_hours_in_day",
      sql`${table.deskOpensMinute} >= 0 and ${table.deskClosesMinute} <= 1440
        and ${table.deskOpensMinute} < ${table.deskClosesMinute}`,
    ),
    // The shape `isValidCalendarDate` checks in full.
    check(
      "shops_reopens_on_is_a_date",
      sql`${table.reopensOn} is null or ${table.reopensOn} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
    // Same days as `parseSeasonStart`.
    check(
      "shops_season_start_month_in_range",
      sql`${table.seasonStartMonth} >= 1 and ${table.seasonStartMonth} <= 12`,
    ),
    check(
      "shops_season_start_day_in_month",
      sql`${table.seasonStartDay} >= 1 and ${table.seasonStartDay} <= 31
        and not (${table.seasonStartMonth} = 2 and ${table.seasonStartDay} > 28)
        and not (${table.seasonStartMonth} in (4, 6, 9, 11) and ${table.seasonStartDay} > 30)`,
    ),

    check(
      "shops_established_year_plausible",
      sql`${table.establishedYear} IS NULL OR (${table.establishedYear} >= 1900 AND ${table.establishedYear} <= 2100)`,
    ),
    // The one shape `src/lib/shop-setup/brand.ts` parses.
    check(
      "shops_brand_color_hex",
      sql`${table.brandColor} IS NULL OR ${table.brandColor} ~ '^#[0-9a-f]{6}$'`,
    ),
    check("shops_gear_setup_minutes_nonnegative", sql`${table.gearSetupMinutes} >= 0`),
    check("shops_briefing_minutes_nonnegative", sql`${table.briefingMinutes} >= 0`),
    check("shops_boat_ride_minutes_nonnegative", sql`${table.boatRideMinutes} >= 0`),
    check("shops_bottom_time_minutes_positive", sql`${table.bottomTimeMinutes} > 0`),
    check("shops_surface_interval_minutes_nonnegative", sql`${table.surfaceIntervalMinutes} >= 0`),
    check(
      "shops_min_turnaround_minutes_range",
      sql`${table.minTurnaroundMinutes} >= 0 and ${table.minTurnaroundMinutes} <= 240`,
    ),
    // Same bounds as `CREW_LEAD_LIMITS` (src/lib/boarding/dock-call.ts).
    check(
      "shops_crew_lead_minutes_range",
      sql`${table.crewLeadMinutes} IS NULL OR (${table.crewLeadMinutes} >= 5 and ${table.crewLeadMinutes} <= 180)`,
    ),
    // Matches `parseDiversPerDivemaster`.
    check(
      "shops_divers_per_divemaster_in_range",
      sql`${table.diversPerDivemaster} >= 1 and ${table.diversPerDivemaster} <= 20`,
    ),
    // A shop must run some kind of dive: every create path defaults to `boat`.
    check(
      "shops_offers_some_dive_mode",
      sql`${table.hasBoatDiving} or ${table.hasShoreDiving} or ${table.hasPoolDiving}`,
    ),
  ],
);

export type MedicalJurisdiction = (typeof medicalJurisdiction.enumValues)[number];

/**
 * The standing roles a person holds in a shop. `assistant_instructor` is a rung, not a boat
 * job, so it is not a `trip_assignment_role` and never clears a "needs an instructor" gap.
 */
export const personRole = pgEnum("person_role", ALL_ROLES);

/**
 * **How a person came to be**, written once by `createPerson`. `seed` is the default; a
 * production row carrying it went around `createPerson` (`personInsert` lint rule).
 */
export const PERSON_ORIGINS = [
  "public_booking",
  "waitlist",
  "last_minute",
  "self_registration",
  "counter",
  "import",
  "invite",
  "onboard",
  "public_order",
  "identity_split",
  "seed",
] as const;
export type PersonOrigin = (typeof PERSON_ORIGINS)[number];
export const personOrigin = pgEnum("person_origin", PERSON_ORIGINS);

export const peopleWithRemoved = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * `COLLATE "und-x-icu"` in the database, set by the baseline migration (Drizzle cannot say it),
     * so names sort alike on PGlite and Postgres (`name-collation.test.ts`).
     */
    fullName: text("full_name").notNull(),
    /** Internal staff-directory image. Does not imply consent for public crew profiles. */
    staffPhotoPath: text("staff_photo_path"),
    diverPhotoPath: text("diver_photo_path"),
    /** Hides the roster fallback after an explicit photo removal. */
    diverPhotoSuppressed: boolean("diver_photo_suppressed").notNull().default(false),
    email: text("email"),
    phone: text("phone"),
    /** Manifests require these. */
    emergencyContactName: text("emergency_contact_name"),
    emergencyContactPhone: text("emergency_contact_phone"),
    /**
     * A calendar date. **Fails open** (H-20260724-certification-levels-agency-rules): `minimum_age`
     * applies only when one is on file.
     */
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    /**
     * **A staffer said, at the counter, this person is 18 or older** (H-20261007-held-seat-split-into);
     * written only by `splitBookingIdentity`. A date of birth nulls this pair.
     */
    adultAttestedAt: timestamp("adult_attested_at", { withTimezone: true }),
    /**
     * Not a typed FK (a self-reference); the row keeps it because the activity log is pruned.
     */
    adultAttestedByPersonId: uuid("adult_attested_by_person_id"),
    /**
     * Dive-accident insurance as free text ("DAN 12345"); never a gate.
     */
    diveInsurance: text("dive_insurance"),
    /**
     * **This person said on a public opt-in that they hold no certification.** Why:
     * `docs/engineering/code-notes/db-schema-core.md`, "noCertificationDeclaredAt".
     */
    noCertificationDeclaredAt: timestamp("no_certification_declared_at", { withTimezone: true }),
    /**
     * **A staffer said this diver never gave that answer.** Why:
     * `docs/engineering/code-notes/db-schema-core.md`, "noCertificationClearedAt".
     */
    noCertificationClearedAt: timestamp("no_certification_cleared_at", { withTimezone: true }),
    /**
     * Not a typed FK (a self-reference). It survives a later public declaration, so an anonymous
     * form cannot erase the shop's audit of its own correction.
     */
    noCertificationClearedByPersonId: uuid("no_certification_cleared_by_person_id"),
    /**
     * A staffer saw this diver dive dry: clears the drysuit-card advisory only, and is **not a card**.
     */
    drysuitExperienceSeenAt: timestamp("drysuit_experience_seen_at", { withTimezone: true }),
    drysuitExperienceSeenByPersonId: uuid("drysuit_experience_seen_by_person_id"),
    drysuitExperienceSeenNote: text("drysuit_experience_seen_note"),
    /**
     * **The last dive the shop knows of, anywhere**, as staff wrote it (ADR 20261023-last-known-dive).
     * **Gates nothing.**
     */
    lastDiveOn: date("last_dive_on", { mode: "string" }),
    /** So a reader can weigh an old word. */
    lastDiveReportedOn: date("last_dive_reported_on", { mode: "string" }),
    /**
     * From the diver's own `Accept-Language`, never a staffer's
     * (ADR 20260731-per-person-notification-locale). Null uses the shop's locale.
     */
    locale: text("locale"),
    /**
     * BCP-47 primary tags, unranked; typed to the fixed set so a writer that skips
     * `setStaffLanguages` fails to compile.
     */
    spokenLanguages: jsonOf("spoken_languages", z.array(z.enum(COMMON_SPOKEN_LANGUAGES)))
      .notNull()
      .default([]),
    /**
     * **When this staff member agreed to be named to divers.** Why:
     * `docs/engineering/code-notes/db-schema-core.md`, "crewPublicConsentAt".
     */
    crewPublicConsentAt: timestamp("crew_public_consent_at", { withTimezone: true }),
    /**
     * **The exact string that publishes**, typed by the person: the consent covers only it.
     */
    crewPublicName: text("crew_public_name"),
    publicStaffProfileEnabled: boolean("public_staff_profile_enabled").notNull().default(false),
    publicStaffProfile: jsonOf(
      "public_staff_profile",
      z.strictObject(publicStaffProfileSchema.shape),
    ),
    /**
     * Opted out of courtesy email (`courtesy-email.ts`); never suppresses confirmations, waiver
     * requests, reminders or a conditions hold.
     */
    courtesyEmailOptOutAt: timestamp("courtesy_email_opt_out_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * Identifying and medical data erased (ADR 20260802-diver-data-erasure). Unlike `deleted_at` it
     * is one-way; the check keeps an erased row removed.
     */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    /** A one-way act is never anonymous. */
    anonymizedByPersonId: uuid("anonymized_by_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    /**
     * The survivor of a staff merge; the source stays a soft-deleted shell so old trails never change
     * owners.
     */
    mergedIntoPersonId: uuid("merged_into_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    mergedByPersonId: uuid("merged_by_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    /**
     * **The booking whose name-only seat made this person**: the parent's door
     * (ADR 20261014-parent-signs-minor-release) opens only where it matches. No FK: import order.
     */
    createdByBookingId: uuid("created_by_booking_id"),
    /** See {@link PERSON_ORIGINS}. */
    origin: personOrigin("origin").notNull().default("seed"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("people_shop_idx").on(table.shopId),
    uniqueIndex("people_shop_id_id_unique").on(table.shopId, table.id),
    index("people_merged_into_idx")
      .on(table.mergedIntoPersonId)
      .where(sql`${table.mergedIntoPersonId} is not null`),
    check(
      "people_anonymized_stays_removed",
      sql`${table.anonymizedAt} is null or ${table.deletedAt} is not null`,
    ),
    check(
      "people_merged_stays_removed",
      sql`${table.mergedIntoPersonId} is null or ${table.deletedAt} is not null`,
    ),
    check(
      "people_merge_metadata_complete",
      sql`(${table.mergedIntoPersonId} is null and ${table.mergedAt} is null and ${table.mergedByPersonId} is null) or (${table.mergedIntoPersonId} is not null and ${table.mergedAt} is not null and ${table.mergedByPersonId} is not null)`,
    ),
    check(
      "people_cannot_merge_into_self",
      sql`${table.mergedIntoPersonId} is null or ${table.mergedIntoPersonId} <> ${table.id}`,
    ),
    emailCheck("people_email_canonical", table.email),
    uniqueIndex("people_shop_email_unique")
      .on(table.shopId, table.email)
      .where(sql`${table.deletedAt} is null and ${table.email} is not null`),
    // Must match `personNameMatch` (src/db/people/person-search.ts), or Postgres skips the index.
    index("people_full_name_trgm_idx").using(
      "gin",
      sql`immutable_unaccent(${table.fullName}) gin_trgm_ops`,
    ),
    index("people_email_trgm_idx").using("gin", sql`${table.email} gin_trgm_ops`),
    index("people_phone_trgm_idx").using("gin", sql`${table.phone} gin_trgm_ops`),
    // Consent and the published name travel together; an empty string is no name.
    check(
      "people_crew_public_name_with_consent",
      sql`(${table.crewPublicConsentAt} is null) = (nullif(btrim(${table.crewPublicName}), '') is null)`,
    ),
    // Must match `person-search.ts`'s digits expression; `[^0-9]`, as drizzle-kit drops `\D`'s backslash.
    index("people_phone_digits_trgm_idx").using(
      "gin",
      sql`regexp_replace(coalesce(${table.phone}, ''), '[^0-9]', '', 'g') gin_trgm_ops`,
    ),
    sameShopKey(table.shopId, table.anonymizedByPersonId, table),
    sameShopKey(table.shopId, table.mergedIntoPersonId, table),
    sameShopKey(table.shopId, table.mergedByPersonId, table),
  ],
);

export const people = pgView("live_people").as((qb) =>
  qb.select().from(peopleWithRemoved).where(isNull(peopleWithRemoved.deletedAt)),
);

export const includingRemoved = (table: typeof peopleWithRemoved) => table;

/**
 * Why: `docs/engineering/code-notes/db-schema-core.md`, "certificationAgency".
 */
export const certificationAgency = pgEnum("certification_agency", CERTIFICATION_AGENCIES);

export type CertificationAgency = (typeof certificationAgency.enumValues)[number];

export const certificationLevel = pgEnum("certification_level", CERTIFICATION_LEVELS);

export const certificationStatus = pgEnum("certification_status", ["pending", "verified"]);

/**
 * Activity-gating specialties on a site or trip: yes/no gates, never ladder rungs. Nitrox is
 * absent: its card gates the booking's mix request, not a site.
 */
export const diveSpecialty = pgEnum("dive_specialty", DIVE_SPECIALTIES);

export type Shop = typeof shops.$inferSelect;

export type Person = typeof peopleWithRemoved.$inferSelect;

export type DiveSpecialty = (typeof diveSpecialty.enumValues)[number];
