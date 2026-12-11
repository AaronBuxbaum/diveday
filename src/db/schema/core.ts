import { isNull, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { NITROX_FILL_METHODS } from "@/lib/gear/nitrox-fill";
import { DEFAULT_SHOP_RENTAL_ITEMS, type RentalPricing } from "@/lib/gear/rentals";
import { DESK_PAYMENTS } from "@/lib/money/desk-payment";
import type { SpokenLanguageTag } from "@/lib/people/spoken-languages";
import type { EmergencyReference } from "@/lib/safety/emergency-reference";
import { DEPTH_UNITS } from "@/lib/sites/depth-units";
import { TEMPERATURE_UNITS } from "@/lib/sites/temperature-units";
import type { TripDefaults } from "@/lib/trips/trip-defaults";
import { appNowTimestamp } from "./columns";

/**
 * The tenant and the person: `shops`, `people` and their roles, the login on
 * `user_accounts`, and the enums several domains share (units, certification
 * agency/level/status, specialties).
 */

/** Selects which diver medical questionnaire a shop presents (src/lib/waivers/medical.ts). */
export const medicalJurisdiction = pgEnum("medical_jurisdiction", ["rstc", "uk"]);

/** How a shop reads depth. Storage stays metres either way (src/lib/sites/depth-units.ts). */
export const depthUnit = pgEnum("depth_unit", DEPTH_UNITS);

/**
 * The six display faces a shop may choose for its storefront's headings
 * (ADR 20260901-diveday-reimagined, decision 2 — Harbor). A closed list rather
 * than free text because the storefront has to be able to *load* the face, and
 * because a face is a claim about the shop's brand that has to arrive intact in
 * every language. The words for each live in `src/lib/shop-setup/brand.ts`, which owns the
 * Google family and fallback stack per code; null means the shop wears Geist.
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
 * How a shop reads water temperature. Storage stays Celsius either way
 * (src/lib/sites/temperature-units.ts).
 */
export const temperatureUnit = pgEnum("temperature_unit", TEMPERATURE_UNITS);

/** How a shop takes money at the desk (src/lib/money/desk-payment.ts). */
export const deskPayment = pgEnum("desk_payment", DESK_PAYMENTS);

/** How a shop fills nitrox, for the counter's O2-clean warning (src/lib/gear/nitrox-fill.ts). */
export const nitroxFillMethod = pgEnum("nitrox_fill_method", NITROX_FILL_METHODS);

export const shops = pgTable(
  "shops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Monotone shop-wide invalidation epoch for offline roll-call note text. */
    offlineErasureEpoch: integer("offline_erasure_epoch").notNull().default(0),
    slug: text("slug").notNull().unique(),
    /** IANA timezone of the physical shop — all schedule display uses this. */
    timezone: text("timezone").notNull(),
    /** BCP 47 locale for public and capability-page copy/formatting. */
    defaultLocale: text("default_locale").notNull().default("en-US"),
    /**
     * ISO 4217 currency (lowercase, Stripe's spelling) for every amount this
     * shop displays or charges — the single source of truth, chosen in
     * settings (docs ADR 20260731-shop-currency). All `*_cents` columns hold
     * this currency's **minor unit**, which is not always 1/100: a zero-decimal
     * currency like JPY stores whole yen, so display divides by the currency's
     * own exponent rather than a hardcoded 100 (`src/lib/money/money.ts`).
     *
     * `shop_stripe_accounts.default_currency` is what Stripe *reports* for the
     * connected account and stays advisory: settings surfaces a mismatch
     * rather than silently overriding what the shop declared here.
     */
    currency: text("currency").notNull().default("usd"),
    /** Starting values copied onto newly scheduled departures. */
    tripDefaults: jsonb("trip_defaults").$type<TripDefaults | null>(),
    /** Whether new Stripe charges should calculate and collect tax. Off by default. */
    taxEnabled: boolean("tax_enabled").notNull().default(false),
    /** Optional shop-configured conservation/park fee passed through per diver. */
    passThroughFee: jsonb("pass_through_fee")
      .$type<{ name: string; amountCents: number } | null>()
      .default(null),
    /** Which medical questionnaire the shop's waivers use; RSTC is the default. */
    jurisdiction: medicalJurisdiction("jurisdiction").notNull().default("rstc"),
    /**
     * Whether this shop reads depths in metres or feet. Display and entry only —
     * `dive_sites.max_depth_meters` is always canonical metres, so switching the
     * unit reinterprets nothing and no stored number ever moves. Metres is the
     * default because the agency standards DiveDay encodes are stated in metres
     * (20260724-course-admission-standards); a US shop flips it once in settings.
     */
    depthUnit: depthUnit("depth_unit").notNull().default("meters"),
    /** Optional one-tap buddy policy; it never changes boarding readiness. */
    requireAdultBuddyForTeens: boolean("require_adult_buddy_for_teens").notNull().default(false),
    /**
     * Display and entry only: `trips.water_temperature_c` is always Celsius.
     * Its own column rather than a reading of `depth_unit`, because plenty of
     * shops publish feet *and* Celsius.
     */
    temperatureUnit: temperatureUnit("temperature_unit").notNull().default("celsius"),
    /**
     * Boat diving defaults on, like `trips.dive_mode`. Off hides Boats and the
     * `boat` mode and stops the Requests planner sizing a day against a hull;
     * it never rewrites departures already on the board.
     */
    hasBoatDiving: boolean("has_boat_diving").notNull().default(true),
    hasShoreDiving: boolean("has_shore_diving").notNull().default(false),
    hasPoolDiving: boolean("has_pool_diving").notNull().default(false),
    /**
     * The shop's target diver-to-divemaster ratio, stored as the divers half:
     * `5` is "5:1". It applies to every dive the shop runs, fun dives and
     * course sessions alike, and it binds nothing — DiveDay shows a departure
     * against it and sizes a day's requests by it, and refuses nothing
     * (`src/lib/crew-and-boats/divemaster-ratio.ts`, ADR 20260820-shop-divemaster-ratio).
     * Not null: every suggestion needs a number.
     */
    diversPerDivemaster: integer("divers_per_divemaster").notNull().default(6),
    /**
     * **Whether the shop plans its crew in DiveDay** — the Crew view of
     * Schedule (shifts, days away, crew asking for a departure), the crew line
     * on the week, and every nudge measured against `divers_per_divemaster`
     * (ADR 20261005-crew-schedule-is-a-setting). On for a new shop; a shop
     * that keeps no roster turns it off.
     *
     * Off never loosens a safety cap. A course session still names its
     * instructor on the trip page, because the agency training ratio refuses
     * seats from that count (`src/lib/training/course-ratios.ts`) whatever this says.
     */
    crewScheduleEnabled: boolean("crew_schedule_enabled").notNull().default(true),
    /**
     * Whether a crew member's own days off wait for an owner or manager to approve them.
     * On for a new shop; off, a crew member's days off are simply approved.
     * Days an owner or manager writes are never held. Set beside the divemaster target in
     * Settings → Team.
     */
    timeOffApprovalEnabled: boolean("time_off_approval_enabled").notNull().default(true),
    /**
     * **Optional features a shop can switch off** (ADR
     * 20261005-optional-shop-features). Each defaults on; off hides the
     * feature on every surface and deletes nothing. What each hides lives in
     * `src/lib/shop-setup/shop-features.ts`.
     */
    walletPassesEnabled: boolean("wallet_passes_enabled").notNull().default(true),
    reviewsEnabled: boolean("reviews_enabled").notNull().default(true),
    conservationEnabled: boolean("conservation_enabled").notNull().default(true),
    coursePulseEnabled: boolean("course_pulse_enabled").notNull().default(true),
    dateRequestsEnabled: boolean("date_requests_enabled").notNull().default(true),
    lastMinuteListEnabled: boolean("last_minute_list_enabled").notNull().default(true),
    tipsEnabled: boolean("tips_enabled").notNull().default(true),
    /** "Our year" on the shopfront: counts only, never money (`src/db/public-year.ts`). */
    publicYearEnabled: boolean("public_year_enabled").notNull().default(true),
    /**
     * **PADI checks (beta)**: "Check with PADI" (DiveChek) on a pending PADI
     * card and the PADI eLearning check on a course roster, both run by the
     * DiveDay extension in a staffer's browser signed in to the PADI Pros'
     * Site under the shop's own membership (H-20261014-padi-divechek, H-20261008-padi-elearning-check). On for a new shop: a shop whose Pros do
     * not want it turns it off on the Features page. Off keeps the "(member
     * sign-in)" link (`src/lib/certifications/agency-check/`).
     */
    padiChecksEnabled: boolean("padi_checks_enabled").notNull().default(true),
    /** Claude's assists (ADR 20261018-claude-assists); off, every feature works without them. */
    claudeSuggestionsEnabled: boolean("claude_suggestions_enabled").notNull().default(true),
    /** The `recap` assist fills an empty crew note unasked; off, the crew approves each one. */
    recapAssistAutoApprove: boolean("recap_assist_auto_approve").notNull().default(true),
    lostFoundEnabled: boolean("lost_found_enabled").notNull().default(true),
    /** Off hides work orders; the rental fleet's service clocks stay, because they are safety. */
    workOrdersEnabled: boolean("work_orders_enabled").notNull().default(true),
    /** Off, no code redeems; a last-minute deal's code still does while that list is on. */
    promoCodesEnabled: boolean("promo_codes_enabled").notNull().default(true),
    /** Off stops selling only: a balance already paid for still redeems. */
    divePackagesEnabled: boolean("dive_packages_enabled").notNull().default(true),
    checkoutRecoveryEnabled: boolean("checkout_recovery_enabled").notNull().default(true),
    buddyLinksEnabled: boolean("buddy_links_enabled").notNull().default(true),
    /**
     * **Buddy credit**: the promotional trip credit, in the shop's minor units,
     * a diver earns once a friend who booked through their link has dived
     * (ADR 20261125-buddy-referral-trip-credit). Zero earns none.
     */
    buddyCreditCents: integer("buddy_credit_cents").notNull().default(0),
    /** Optional trip planning; membership never controls presence or readiness. */
    buddyTeamsEnabled: boolean("buddy_teams_enabled").notNull().default(true),
    /** Off hides sightings everywhere; roll call and head count never change. */
    sightingsEnabled: boolean("sightings_enabled").notNull().default(true),
    /** Off takes no upload; photos already added stay visible to staff so one can be taken down. */
    diverPhotosEnabled: boolean("diver_photos_enabled").notNull().default(true),
    selfRegistrationEnabled: boolean("self_registration_enabled").notNull().default(true),
    /**
     * Off, nobody new joins and the list sends nothing; divers already waiting
     * stay until someone handles them, and the roll still moves sailed interests.
     */
    waitlistEnabled: boolean("waitlist_enabled").notNull().default(true),
    /** Off silences suggestions only; an invite a staffer picks themselves still sends. */
    pastDiverInvitesEnabled: boolean("past_diver_invites_enabled").notNull().default(true),
    /** Off takes no new request; an open one stays on Today until handled. */
    helpRequestsEnabled: boolean("help_requests_enabled").notNull().default(true),
    partnerLinksEnabled: boolean("partner_links_enabled").notNull().default(true),
    /** Off skips the plain hello only; a diver with something still due gets it. */
    weekOutReminderEnabled: boolean("week_out_reminder_enabled").notNull().default(true),
    /** Off by default: it adds mail to a personal inbox (glossary "Seat-sold alert"). */
    seatSoldAlertsEnabled: boolean("seat_sold_alerts_enabled").notNull().default(false),
    /** Off by default: the owner publishes the safety record by choosing to. */
    safetyRecordEnabled: boolean("safety_record_enabled").notNull().default(false),
    /** Rides on date requests: offered only while those are on and the shop runs boats. */
    privateChartersEnabled: boolean("private_charters_enabled").notNull().default(true),
    publicStaffProfilesEnabled: boolean("public_staff_profiles_enabled").notNull().default(true),
    computerDivesEnabled: boolean("computer_dives_enabled").notNull().default(true),
    coursesEnabled: boolean("courses_enabled").notNull().default(true),
    embedsEnabled: boolean("embeds_enabled").notNull().default(true),
    /**
     * The instant the last seat-sold alert pass covered, the cursor that makes
     * an hour's batch exactly once: the next pass reports the seats sold after
     * it. Null until the first pass, which starts from an hour ago.
     */
    seatSoldAlertedThrough: timestamp("seat_sold_alerted_through", { withTimezone: true }),
    /**
     * **Marine forecast**: the automated outlook on a public trip page until
     * the crew writes a read; off, none is fetched and the crew's words stay.
     */
    publicConditionsEnabled: boolean("public_conditions_enabled").notNull().default(true),
    /** **Morning Report** (`/s/<shop>/conditions`): off until the owner publishes it. */
    morningReportEnabled: boolean("morning_report_enabled").notNull().default(false),
    /** Off hides the field guide and keeps it; a site save writes none of it. */
    fieldGuideEnabled: boolean("field_guide_enabled").notNull().default(true),
    /** Published front-desk address; null rather than a guessed staff address. */
    contactEmail: text("contact_email"),
    /**
     * When the shop proved it controls `contactEmail` (ADR
     * 20260902-sender-standards-for-ses). Cleared by any change to the address.
     * Only a confirmed address becomes `Reply-To` on diver mail.
     */
    contactEmailConfirmedAt: timestamp("contact_email_confirmed_at", { withTimezone: true }),
    /**
     * The token in this shop's inbound reply address —
     * `reply+<token>@<inbound domain>` is the `Reply-To` on every email the
     * shop sends through DiveDay, so a diver who hits reply lands in the
     * shop's own inbox (ADR 20260907-two-way-inbox). Unguessable; attribution
     * is by the token alone, then the sender is matched inside that shop.
     */
    inboundEmailToken: uuid("inbound_email_token").notNull().defaultRandom(),
    contactPhone: text("contact_phone"),
    /** Where a review request sends a diver; none set skips the ask (ADR 20260726-post-trip-review-request). */
    reviewUrl: text("review_url"),
    /** The shop's business address, each part optional; `addressCountry` is ISO 3166-1 alpha-2. */
    addressStreet: text("address_street"),
    addressLocality: text("address_locality"),
    addressRegion: text("address_region"),
    addressPostalCode: text("address_postal_code"),
    addressCountry: text("address_country"),
    /** Diver-facing suggestions shown on every trip; owners configure these once per shop. */
    packingList: jsonb("packing_list")
      .$type<string[]>()
      .notNull()
      .default(["Swimsuit and towel", "Reef-safe sun protection"]),
    /** A flag, not a `packing_list` line, so it can be left off for a try-dive student (`packsLogbook`). */
    packingLogbook: boolean("packing_logbook").notNull().default(true),
    /**
     * The gear and services this shop offers (ShopCatalogKind values,
     * src/lib/gear/rentals.ts): what a diver may pick, and whether nitrox can
     * be requested at all (shopOffersNitrox).
     */
    rentalItems: jsonb("rental_items")
      .$type<string[]>()
      .notNull()
      .default([...DEFAULT_SHOP_RENTAL_ITEMS]),
    /** What a diver is quoted for rental gear (minor units); unpriced reads "ask the shop". */
    rentalPricing: jsonb("rental_pricing")
      .$type<RentalPricing>()
      .notNull()
      .default({ setCents: null, perItemCents: {}, nitroxCents: null }),
    /**
     * The shop's own rental terms, printed on every rental ticket (ADR
     * 20260815-minimal-gear-register). Never a liability release: the waiver
     * is the only thing a diver signs away anything on.
     */
    rentalTerms: text("rental_terms"),
    /** What the `inbox-draft` assist may quote (`replyFacts`); never a diver's details. */
    replyNotes: text("reply_notes"),
    /** Months between a customer's regulator services (`suggestCareDueOn`); the fleet keeps its own clocks. */
    customerRegulatorServiceMonths: integer("customer_regulator_service_months")
      .notNull()
      .default(12),
    /**
     * Read only by the O2-clean warning (`o2CleanWarnsForFill`). Advisory;
     * blending is the default so an unset shop warns on every EANx fill.
     */
    nitroxFillMethod: nitroxFillMethod("nitrox_fill_method").notNull().default("blending"),
    /**
     * **The numbers a crew reaches for during, not after** — the shop's own
     * chamber, dive-accident hotline, coastguard, vessel and shore contact, and
     * its emergency action plan (`src/lib/safety/emergency-reference.ts`). It
     * rides in the encrypted offline snapshot.
     *
     * DiveDay ships no values: a default would be a confidently wrong number
     * on the one screen that cannot afford one.
     */
    emergencyReference: jsonb("emergency_reference")
      .$type<EmergencyReference>()
      .notNull()
      .default({ lines: [], vessel: "", shoreContact: "", plan: "" }),
    /**
     * **The shore contact's address for a stale roll call**
     * (H-20261014-stale-roll-call-recipients): the one person outside the shop's accounts who hears
     * when an
     * after-dive roll call is still open after the boat was due back
     * (`sendStaleRollCallAlerts`). Stored only with its recorded consent (the
     * check below). The person id has no foreign key: a `shops -> people` key
     * would turn the demo cascade into a cycle.
     */
    shoreAlertEmail: text("shore_alert_email"),
    shoreAlertConsentAt: timestamp("shore_alert_consent_at", { withTimezone: true }),
    shoreAlertConsentByPersonId: uuid("shore_alert_consent_by_person_id"),
    /**
     * The shore contact confirmed the inbox (H-20261014-stale-roll-call-recipients).
     * Nothing is sent before it is set (`shoreAlertRecipient`); cleared with
     * any change of address.
     */
    shoreAlertConfirmedAt: timestamp("shore_alert_confirmed_at", { withTimezone: true }),
    /**
     * The bookkeeper's address for the month-end email (ADR
     * 20261016-bookkeeper-month-end-email), stored only with who set it and when.
     * `bookkeeper_sent_month` is the claim, moved in the statement that decides
     * to send, so two passes cannot both send one month.
     */
    bookkeeperEmail: text("bookkeeper_email"),
    bookkeeperEmailSetAt: timestamp("bookkeeper_email_set_at", { withTimezone: true }),
    bookkeeperEmailSetByPersonId: uuid("bookkeeper_email_set_by_person_id"),
    bookkeeperSentMonth: text("bookkeeper_sent_month"),
    /**
     * The bookkeeper confirmed this inbox: no file leaves until it is set. Any
     * change of address clears all three columns.
     */
    bookkeeperConfirmedAt: timestamp("bookkeeper_confirmed_at", { withTimezone: true }),
    bookkeeperConfirmTokenHash: text("bookkeeper_confirm_token_hash"),
    bookkeeperConfirmExpiresAt: timestamp("bookkeeper_confirm_expires_at", {
      withTimezone: true,
    }),
    /** The last month-end send hard-bounced. Informs only: the pass keeps sending. */
    bookkeeperBouncedAt: timestamp("bookkeeper_bounced_at", { withTimezone: true }),
    /**
     * A name that could pass for a brand: while flagged and not cleared since,
     * mail leaves as plain "DiveDay" (`shopNameUnderReview`). Never blocks sending.
     */
    nameFlaggedAt: timestamp("name_flagged_at", { withTimezone: true }),
    nameClearedAt: timestamp("name_cleared_at", { withTimezone: true }),
    /** Minutes before departure divers are asked to be at the dock. */
    dockCallMinutes: integer("dock_call_minutes").notNull().default(30),
    /** Hotel pickups: `/ready` asks, the manifest lists who to collect. */
    offersHotelPickup: boolean("offers_hotel_pickup").notNull().default(true),
    /** Card, cash or both; null adds nothing to "due at the shop". */
    deskPayment: deskPayment("desk_payment"),
    /**
     * The rest of the shop's dock-day rhythm, in minutes (src/lib/sites/diver-planning.ts).
     * Zero is meaningful on the four that allow it: it takes the beat out of
     * the day rather than putting it at the departure. `bottom_time_minutes` is
     * the one with no such reading, so its CHECK floors it above zero.
     */
    gearSetupMinutes: integer("gear_setup_minutes").notNull().default(0),
    briefingMinutes: integer("briefing_minutes").notNull().default(15),
    boatRideMinutes: integer("boat_ride_minutes").notNull().default(20),
    bottomTimeMinutes: integer("bottom_time_minutes").notNull().default(45),
    surfaceIntervalMinutes: integer("surface_interval_minutes").notNull().default(60),
    /**
     * The shortest gap the shop wants between one departure due back and the
     * next on the same hull or crew. Advice on the Move panel only; never a
     * refusal or a clash (H-20260916-may-one-hull-carry). Zero turns it off.
     */
    minTurnaroundMinutes: integer("min_turnaround_minutes").notNull().default(30),
    /**
     * How many minutes before the divers' dock call the crew are asked to be
     * at the dock (H-20261022-crew-arrive-before-divers: shop-wide,
     * default 30). A crew member's own shift still wins; null means crew read
     * the divers' time (`crewCallAt`).
     */
    crewLeadMinutes: integer("crew_lead_minutes").default(30),
    /**
     * Where the shop's season starts (ADR 20260904-reef-all-the-way-down).
     * Month and day, not a date: `seasonStartInstant` picks the year. February
     * caps at 28 so no reader needs a leap-day clamp.
     */
    seasonStartMonth: integer("season_start_month").notNull().default(1),
    seasonStartDay: integer("season_start_day").notNull().default(1),
    /** Shop-local date the shop is back on the water; a passed date says nothing (`off-season.ts`). */
    reopensOn: text("reopens_on"),
    /**
     * **When somebody is at the desk**, as minutes after shop-local midnight:
     * opens inclusive, closes exclusive, the same window every day. A diver
     * message that lands outside it pings the staff who asked to hear
     * (`src/lib/messages/desk-hours.ts`).
     */
    deskOpensMinute: integer("desk_opens_minute").notNull().default(480),
    deskClosesMinute: integer("desk_closes_minute").notNull().default(1080),
    /** The footer prints desk hours only once set: the default is a guess, not a promise. */
    deskHoursConfirmedAt: timestamp("desk_hours_confirmed_at", { withTimezone: true }),
    /**
     * When the shop last saved its units. Onboarding derives them from the
     * timezone, and a derived default nobody looked at still misprices and
     * misconverts, so the setup checklist asks.
     */
    unitsConfirmedAt: timestamp("units_confirmed_at", { withTimezone: true }),
    isDemo: boolean("is_demo").notNull().default(false),
    /** On the shop, not the account: a demo visitor switches accounts inside one shop. */
    demoStartsDismissedAt: timestamp("demo_starts_dismissed_at", { withTimezone: true }),
    /** When the owner hid the first-run checklist (`first-run.ts`); the shop's, not an account's. */
    setupHiddenAt: timestamp("setup_hidden_at", { withTimezone: true }),
    /** Set, the public pages are noindex and leave the sitemap (ADR 20260813-search-listing-is-a-choice). */
    searchListingOptOutAt: timestamp("search_listing_opt_out_at", { withTimezone: true }),
    /** One line the shop posts and later removes ("Lobster mini-season boats are open"). */
    noticeText: text("notice_text"),
    /** Which section opens the storefront under the welcome: the schedule or the courses. */
    storefrontLeads: text("storefront_leads").notNull().default("schedule"),
    /**
     * The one departure or course featured above the schedule. Plain ids, not
     * foreign keys: read back through the live public scope, a gone pick just
     * stops showing.
     */
    pickTripId: uuid("pick_trip_id"),
    pickCourseId: uuid("pick_course_id"),
    welcomeText: text("welcome_text"),
    welcomeSigner: text("welcome_signer"),
    tagline: text("tagline"),
    description: text("description"),
    logoUrl: text("logo_url"),
    /**
     * The shop's own brand, an optional overlay on DiveDay's tokens (ADR
     * 20260901-diveday-reimagined). `src/lib/shop-setup/brand.ts` derives every
     * shade from `brand_color` and checks contrast, so nothing else is stored.
     */
    brandColor: text("brand_color"),
    brandDisplayFont: brandDisplayFont("brand_display_font"),
    brandHeroImageUrl: text("brand_hero_image_url"),
    /** Real alt text, staff-authored, for the hero photograph. */
    brandHeroImageAlt: text("brand_hero_image_alt"),
    /** The storefront's photo strip: first-party URLs only, decorative, so no alt text. */
    shopfrontPhotoUrls: jsonb("shopfront_photo_urls").$type<string[]>().notNull().default([]),
    /** The year the shop opened, for "Since 1998" on the badge wall. */
    establishedYear: integer("established_year"),
    /**
     * The badge wall: `BRAND_BADGE_CODES` codes, never words, so a badge
     * arrives in every language. Logos per H-20261123-badge-logos-shipped.
     * These are shop claims.
     */
    brandBadges: jsonb("brand_badges").$type<string[]>().notNull().default([]),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("shops_inbound_email_token_unique").on(table.inboundEmailToken),
    uniqueIndex("shops_bookkeeper_confirm_token_hash_unique").on(table.bookkeeperConfirmTokenHash),
    // The find-your-booking picker searches name and town with a leading wildcard (DATA-L6).
    index("shops_name_trgm_idx").using("gin", sql`${table.name} gin_trgm_ops`),
    index("shops_address_locality_trgm_idx").using(
      "gin",
      sql`${table.addressLocality} gin_trgm_ops`,
    ),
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
    // The bookkeeper's address exists only with who set it and when.
    check(
      "shops_bookkeeper_email_provenance",
      sql`(${table.bookkeeperEmail} is null and ${table.bookkeeperEmailSetAt} is null
        and ${table.bookkeeperEmailSetByPersonId} is null)
        or (${table.bookkeeperEmail} is not null and ${table.bookkeeperEmailSetAt} is not null
        and ${table.bookkeeperEmailSetByPersonId} is not null)`,
    ),
    // A confirmation, or a link to give one, exists only for an address on file.
    check(
      "shops_bookkeeper_confirmation_has_address",
      sql`${table.bookkeeperEmail} is not null
        or (${table.bookkeeperConfirmedAt} is null and ${table.bookkeeperConfirmTokenHash} is null)`,
    ),
    // A bounce is about the address on file; none is held without one.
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
    // A confirmation vouches for an address; there is none without one.
    check(
      "shops_shore_alert_confirmed_has_address",
      sql`${table.shoreAlertConfirmedAt} is null or ${table.shoreAlertEmail} is not null`,
    ),
    check(
      "shops_customer_regulator_service_months_choice",
      sql`${table.customerRegulatorServiceMonths} in (12, 24)`,
    ),
    // The same window `parseDeskHours` accepts (`src/lib/messages/desk-hours.ts`): a
    // day's minutes, opening before closing.
    check(
      "shops_desk_hours_in_day",
      sql`${table.deskOpensMinute} >= 0 and ${table.deskClosesMinute} <= 1440
        and ${table.deskOpensMinute} < ${table.deskClosesMinute}`,
    ),
    // The shape `isValidCalendarDate` checks in full (src/lib/time/calendar-date.ts);
    // the settings action refuses an impossible day before it gets here.
    check(
      "shops_reopens_on_is_a_date",
      sql`${table.reopensOn} is null or ${table.reopensOn} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
    // The same days `parseSeasonStart` accepts (`src/lib/reports/season.ts`).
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
    // `#rrggbb`, lowercase, or nothing — the one shape `src/lib/shop-setup/brand.ts` parses.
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
    // The same bounds as `CREW_LEAD_LIMITS` (src/lib/boarding/dock-call.ts) and the form.
    check(
      "shops_crew_lead_minutes_range",
      sql`${table.crewLeadMinutes} IS NULL OR (${table.crewLeadMinutes} >= 5 and ${table.crewLeadMinutes} <= 180)`,
    ),
    // Matches `parseDiversPerDivemaster`; above twenty it no longer describes supervision.
    check(
      "shops_divers_per_divemaster_in_range",
      sql`${table.diversPerDivemaster} >= 1 and ${table.diversPerDivemaster} <= 20`,
    ),
    /**
     * A shop that runs no dives at all cannot schedule one, and every create
     * path defaults to `boat`, so an all-false row would leave the builder with
     * nothing to offer and a departure whose mode the shop has disowned.
     */
    check(
      "shops_offers_some_dive_mode",
      sql`${table.hasBoatDiving} or ${table.hasShoreDiving} or ${table.hasPoolDiving}`,
    ),
  ],
);

export type MedicalJurisdiction = (typeof medicalJurisdiction.enumValues)[number];

/**
 * The standing roles a person holds in a shop. Keep aligned with `ALL_ROLES`
 * in src/lib/accounts/authz.ts.
 *
 * `assistant_instructor` is a **rung**, not a job on a boat, so it is not in
 * `trip_assignment_role`: filed as `instructor`, an AI would earn a full
 * instructor's student allowance and clear a "needs an instructor" gap.
 */
export const personRole = pgEnum("person_role", [
  "owner",
  "manager",
  "instructor",
  "assistant_instructor",
  "divemaster",
  "captain",
  "crew",
  "diver",
]);

/**
 * **How a person came to be**: the door that minted the row,
 * written once at birth by `createPerson` (`src/db/people/people.ts`) and never changed.
 * A code, not a sentence, so a destination system and the counter can read it
 * the same way. `seed` is the database default and means nobody's door wrote the
 * row (a seed, a test fixture); a production row that carries it went around
 * `createPerson`, which `scripts/check-person-door.mjs` refuses.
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
     * **`COLLATE "und-x-icu"` in the database**, set by the baseline
     * migration's collation block (drizzle cannot say it). On the column, so
     * every `orderBy(people.fullName)` and `offsetPage` sorts `Ángel` near the
     * top on PGlite and Postgres alike (`name-collation.test.ts`).
     */
    fullName: text("full_name").notNull(),
    /** Internal staff-directory image. Does not imply consent for public crew profiles. */
    staffPhotoPath: text("staff_photo_path"),
    /** Private, access-checked diver portrait; public staff portraits stay separate. */
    diverPhotoPath: text("diver_photo_path"),
    /** Hide diver roster fallback after an explicit photo removal. */
    diverPhotoSuppressed: boolean("diver_photo_suppressed").notNull().default(false),
    /** Nullable: walk-ups may not have one on file yet. */
    email: text("email"),
    phone: text("phone"),
    /** Manifests require these; nullable until collected at booking/check-in. */
    emergencyContactName: text("emergency_contact_name"),
    emergencyContactPhone: text("emergency_contact_phone"),
    /**
     * Date-only: a birthday is a calendar fact. **Fails open**
     * (H-20260724-certification-levels-agency-rules, option B): `minimum_age`
     * is enforced only when a date is on file; real age checks are at the dock.
     */
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    /**
     * **When a staffer said, at the counter, that this person is 18 or older**
     * without giving a date of birth (H-20261007-held-seat-split-into). Written
     * only by `splitBookingIdentity`, whose common case is a minor booked with
     * a parent's email. A date of birth replaces it: typing one or merging
     * nulls this pair, so a later cleared date cannot revive the claim.
     */
    adultAttestedAt: timestamp("adult_attested_at", { withTimezone: true }),
    /**
     * Which staffer gave that answer. Not a typed FK, for the self-reference
     * reason `no_certification_cleared_by_person_id` gives: the row's own
     * trail, because an age answer outlives the pruned activity log.
     */
    adultAttestedByPersonId: uuid("adult_attested_by_person_id"),
    /**
     * Dive-accident insurance the diver carries — DAN or another provider, as
     * free text ("DAN 12345"). A safety detail the crew wants on hand in an
     * incident, never a gate; null until the diver or staff records it
     * (docs/product/glossary.md — "DAN").
     */
    diveInsurance: text("dive_insurance"),
    /**
     * **When this person said, on a public opt-in, that they hold no
     * certification at all** — Discover Scuba and Try Scuba customers,
     * snorkellers, the non-diving half of a couple, somebody booked onto a
     * course they have not started. Null means they never said it.
     *
     * Why, at length: `docs/engineering/code-notes/db-schema-core.md`, "noCertificationDeclaredAt".
     */
    noCertificationDeclaredAt: timestamp("no_certification_declared_at", { withTimezone: true }),
    /**
     * **When a staffer said this diver never gave that answer** — the eraser
     * for a stamp above that a stranger typed.
     *
     * Why, at length: `docs/engineering/code-notes/db-schema-core.md`, "noCertificationClearedAt".
     */
    noCertificationClearedAt: timestamp("no_certification_cleared_at", { withTimezone: true }),
    /**
     * Which staff member cleared it. Not a typed FK: a self-referencing
     * `references()` trips drizzle's type inference.
     *
     * **It survives a later public declaration, and the column beside it does
     * not**: an anonymous form must not erase the shop's audit of its own
     * correction. Set with a null `cleared_at` reads as *corrected once, and
     * stated again since*.
     */
    noCertificationClearedByPersonId: uuid("no_certification_cleared_by_person_id"),
    /**
     * A staffer has seen this diver dive dry. Clears the drysuit-card advisory
     * (`checkDrysuitCard`) and nothing else: it is **not a card**, and a
     * `drysuit` requirement still refuses without one. Staff-only.
     */
    drysuitExperienceSeenAt: timestamp("drysuit_experience_seen_at", { withTimezone: true }),
    /** Not a typed FK, as `no_certification_cleared_by_person_id`. */
    drysuitExperienceSeenByPersonId: uuid("drysuit_experience_seen_by_person_id"),
    /** What the staffer saw, in their words; required by the writer. */
    drysuitExperienceSeenNote: text("drysuit_experience_seen_note"),
    /**
     * **The last dive the shop knows of, anywhere**, as a staff member wrote
     * it on the diver's record (ADR 20261023-last-known-dive): a calendar day,
     * which stays true where a band goes stale. Read through `lastKnownDive`,
     * beside the shop's own dive days. **Gates nothing.**
     */
    lastDiveOn: date("last_dive_on", { mode: "string" }),
    /** The day `last_dive_on` was reported, so a reader can weigh an old word. */
    lastDiveReportedOn: date("last_dive_reported_on", { mode: "string" }),
    /**
     * The language this diver reads, from the `Accept-Language` of a request
     * they made themselves, never a staffer's (ADR
     * 20260731-per-person-notification-locale). Null uses the shop's locale.
     */
    locale: text("locale"),
    /**
    /**
     * Languages a staff member can speak with a diver: BCP-47 primary tags, no
     * ranking, because "we speak German" is the whole claim a badge can make.
     * Typed to the fixed set so a writer that skips `setStaffLanguages` fails
     * to compile.
     */
    spokenLanguages: jsonb("spoken_languages").$type<SpokenLanguageTag[]>().notNull().default([]),
    /**
     * **When this staff member agreed to be named to divers** -- null until they say so, which is
     * every row.
     *
     * Why, at length: `docs/engineering/code-notes/db-schema-core.md`, "crewPublicConsentAt".
     */
    crewPublicConsentAt: timestamp("crew_public_consent_at", { withTimezone: true }),
    /**
     * **The exact string that publishes**, typed by the person: splitting
     * `full_name` would publish "Tanaka" of "Tanaka Keiko", which the consent
     * does not cover. Paired with the stamp by a check constraint below.
     */
    crewPublicName: text("crew_public_name"),
    publicStaffProfileEnabled: boolean("public_staff_profile_enabled").notNull().default(false),
    publicStaffProfile:
      jsonb("public_staff_profile").$type<
        import("@/lib/public-site/public-staff-profile").PublicStaffProfile
      >(),
    /**
     * The person opted out of courtesy email (the kinds listed in
     * `src/db/messages/courtesy-email.ts`). Never suppresses confirmations,
     * waiver requests, trip reminders or a conditions hold.
     */
    courtesyEmailOptOutAt: timestamp("courtesy_email_opt_out_at", { withTimezone: true }),
    /** Keeps history intact while removing a person from active shop workspaces. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * Set when this person's identifying and medical data was destructively
     * erased across the shop's tables (ADR 20260802-diver-data-erasure). Not
     * `deleted_at`: removal is reversible, erasure is not, and the check below
     * keeps an erased row removed so `restoreDiver` cannot resurrect it.
     */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    /** The owner who ordered the erasure: a one-way act is never anonymous. */
    anonymizedByPersonId: uuid("anonymized_by_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    /**
     * The surviving person record after an explicit staff merge. The source
     * row remains as a soft-deleted, auditable shell so old activity trails and
     * exported identifiers never silently change owners.
     */
    mergedIntoPersonId: uuid("merged_into_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    mergedByPersonId: uuid("merged_by_person_id").references(
      (): AnyPgColumn => peopleWithRemoved.id,
    ),
    /**
     * **The booking whose name-only seat made this person.** The parent's door
     * (ADR 20261014-parent-signs-minor-release) opens only where this equals
     * the seat's booking; a merge keeps the survivor's stamp. No foreign key:
     * `bookings` is declared in a module that imports this one.
     */
    createdByBookingId: uuid("created_by_booking_id"),
    /** How this person came to be; see {@link PERSON_ORIGINS}. Written once, at birth. */
    origin: personOrigin("origin").notNull().default("seed"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("people_shop_idx").on(table.shopId),
    uniqueIndex("people_shop_id_id_unique").on(table.shopId, table.id),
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
    // Case-insensitive so one diver's history never splits across two rows;
    // partial on live rows, so a removed person's email frees up.
    uniqueIndex("people_shop_email_unique")
      .on(table.shopId, sql`lower(${table.email})`)
      .where(sql`${table.deletedAt} is null and ${table.email} is not null`),
    // Backs the leading-wildcard ILIKE every staff box runs: only pg_trgm's GIN index can serve
    // `ilike '%query%'`. The name without its accents ("Jose" finds José), in the same
    // expression as `personNameMatch` (src/db/people/person-search.ts), or Postgres will not use it.
    index("people_full_name_trgm_idx").using(
      "gin",
      sql`immutable_unaccent(${table.fullName}) gin_trgm_ops`,
    ),
    index("people_email_trgm_idx").using("gin", sql`${table.email} gin_trgm_ops`),
    index("people_phone_trgm_idx").using("gin", sql`${table.phone} gin_trgm_ops`),
    // The same column with its punctuation removed: `people.phone` is free text ("+1 305 555
    // 0142"), and search compares the digits off a caller ID to digits, indexed. The
    // expression here must stay character-for-character identical to the one in
    // `src/db/people/person-search.ts`, or Postgres will not use this index at all.
    //
    // `[^0-9]`, not `\D`: drizzle-kit's migration writer swallows the backslash.
    // Consent and the published name travel together, in both directions; an
    // empty string counts as no name.
    check(
      "people_crew_public_name_with_consent",
      sql`(${table.crewPublicConsentAt} is null) = (nullif(btrim(${table.crewPublicName}), '') is null)`,
    ),
    index("people_phone_digits_trgm_idx").using(
      "gin",
      sql`regexp_replace(coalesce(${table.phone}, ''), '[^0-9]', '', 'g') gin_trgm_ops`,
    ),
  ],
);

export const people = pgView("live_people").as((qb) =>
  qb.select().from(peopleWithRemoved).where(isNull(peopleWithRemoved.deletedAt)),
);

export const includingRemoved = (table: typeof peopleWithRemoved) => table;

export const personRoles = pgTable(
  "person_roles",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    role: personRole("role").notNull(),
  },
  (table) => [primaryKey({ columns: [table.personId, table.role] })],
);

/**
 * The agencies a diver's card can be recorded under.
 *
 * Why, at length: `docs/engineering/code-notes/db-schema-core.md`, "certificationAgency".
 */
export const certificationAgency = pgEnum("certification_agency", CERTIFICATION_AGENCIES);

/** One name for the agency list, so a widening lands everywhere at once. */
export type CertificationAgency = (typeof certificationAgency.enumValues)[number];

export const certificationLevel = pgEnum("certification_level", CERTIFICATION_LEVELS);

export const certificationStatus = pgEnum("certification_status", ["pending", "verified"]);

/**
 * Activity-gating specialties that attach to a site or trip ("this wreck
 * requires AOW + Deep"). Each is a distinct yes/no gate, never a ladder rung,
 * so they live apart from the recreational-level rank map in readiness.ts.
 * Nitrox is deliberately absent: the nitrox card gates the per-booking
 * mix request, not a site.
 */
export const diveSpecialty = pgEnum("dive_specialty", [
  "deep",
  "wreck",
  "night",
  "drysuit",
  "cavern",
]);

/** `invited` cannot sign in, like `disabled`, until `/invite/[token]` (ADR 20260726-staff-invite-accounts). */
export const accountStatus = pgEnum("account_status", ["invited", "active", "disabled"]);

/**
 * A login method attached to a person — not an identity. Roles stay on
 * person_roles; staff-ness is derived, never stored here (ADR-0006).
 */
export const userAccounts = pgTable(
  "user_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    email: text("email").notNull(),
    /**
     * Ours, not better-auth's, and nullable because its adapter refuses a
     * required column it never writes. Every writer sets one, and
     * `verifyCredentials` falls back to a decoy hash, so a null never matches.
     */
    hashedPassword: text("hashed_password"),
    status: accountStatus("status").notNull().default("active"),
    /** Set by `/verify/[token]`; not a sign-in gate (ADR 20260725-account-lifecycle-emails). */
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    /** better-auth's boolean mirror of `emailVerifiedAt`, which our code reads. */
    emailVerified: boolean("email_verified").notNull().default(false),
    /**
     * better-auth fields with nowhere honest to live. `name` must be a string
     * for its cookie cache, so it stays empty rather than drift from
     * `people.full_name`; nothing reads either.
     */
    name: text("name").notNull().default(""),
    image: text("image"),
    /** Per account, not per device, so the shared tablet and a phone agree. */
    orientationDismissedAt: timestamp("orientation_dismissed_at", { withTimezone: true }),
    /**
     * This person's own answer to the Monday email (`src/lib/reports/weekly-digest.ts`).
     * Null until they give one, and null means their role's default: on for an
     * owner, off for everyone else (`weeklyDigestWanted`). Stored as the answer,
     * so a promoted owner gets the email and "never chose" stays its own state.
     */
    weeklyDigest: boolean("weekly_digest"),
    /**
     * This person's own answer to the after-hours desk ping
     * (`src/lib/messages/desk-hours.ts`). Null until they give one, and null means their
     * role's default: on for an owner or a manager, off for everyone else
     * (`afterHoursPingWanted`), stored as the answer for the reason
     * `weekly_digest` is.
     */
    afterHoursPing: boolean("after_hours_ping"),
    /**
     * This person's own answer to the "How it went" email after each
     * departure (`src/features/day/how-it-went/email.ts`). Null until they give
     * one, and null means their role's default: on for an owner, off for
     * everyone else (`howItWentEmailWanted`), stored as the answer for the
     * reason `weekly_digest` is.
     */
    howItWentEmail: boolean("how_it_went_email"),
    /** This owner's or manager's answer to the seat-sold email; null means on (`seatSoldEmailWanted`). */
    seatSoldEmail: boolean("seat_sold_email"),
    /**
     * When the last after-hours ping went to this person: the batching clock.
     * A ping is claimed by moving this forward only when it is older than
     * `AFTER_HOURS_PING_INTERVAL_MS`, so two messages landing together send
     * one email, and a quiet night sends at most one per interval.
     */
    afterHoursPingedAt: timestamp("after_hours_pinged_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * better-auth's core `user` model requires an `updatedAt`; nothing in
     * this app reads it (our own writers below don't set it, and we never
     * go through better-auth's own update-user endpoint), so it is exactly
     * as stale as `createdAt` unless a future better-auth-owned write path
     * starts touching it.
     */
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("user_accounts_email_unique").on(table.email),
    uniqueIndex("user_accounts_person_unique").on(table.personId),
  ],
);

export type Shop = typeof shops.$inferSelect;

export type Person = typeof peopleWithRemoved.$inferSelect;

export type DiveSpecialty = (typeof diveSpecialty.enumValues)[number];
