import { shopPricesIncludeTax } from "@/lib/money/tax";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

export const SHOP_PROFILE_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "shop.csv",
    header: [
      "name",
      "slug",
      "timezone",
      "default_locale",
      // Every other file's `*_cents` counts this currency's minor unit.
      "currency",
      "tax_enabled",
      "prices_include_tax",
      "pass_through_fee",
      "medical_jurisdiction",
      "depth_unit",
      "require_adult_buddy_for_teens",
      "temperature_unit",
      "has_boat_diving",
      "has_shore_diving",
      "has_pool_diving",
      // The shop's target diver-to-divemaster ratio, stored as the divers
      // half (ADR 20260820-shop-divemaster-ratio). The bundle is also the
      // backup, and a shop restoring from one must come back planning and
      // crewing against its own number rather than the default.
      "divers_per_divemaster",
      "crew_schedule_enabled",
      // Whether a crew member's own days off wait for an OK: a restore must not
      // start holding (or stop holding) days off the shop chose otherwise on.
      "time_off_approval_enabled",
      // Which optional features the shop switched off (ADR
      // 20261005-optional-shop-features): a restore must not quietly
      // turn reviews or tips back on for a shop that chose not to ask.
      "wallet_passes_enabled",
      "reviews_enabled",
      "date_requests_enabled",
      "last_minute_list_enabled",
      "tips_enabled",
      // Off unless the shop said yes: a restore must not publish its counts
      // for a shop that never chose to.
      "public_year_enabled",
      "safety_record_enabled",
      // The shop's own yes to the PADI checks (H-20261014-padi-divechek): a restore must not
      // run them under a PADI membership whose shop never chose to.
      "padi_checks_enabled",
      // The shop's own Claude switch (ADR 20261018-claude-assists): a shop
      // that said no must not come back with assists on.
      "claude_suggestions_enabled",
      // Off unless the shop said yes: a restore must not send unread recap
      // highlights for a shop that approves each one.
      "recap_assist_auto_approve",
      "lost_found_enabled",
      "work_orders_enabled",
      "promo_codes_enabled",
      "dive_packages_enabled",
      "checkout_recovery_enabled",
      "buddy_links_enabled",
      "buddy_credit_cents",
      "buddy_teams_enabled",
      "sightings_enabled",
      "conservation_enabled",
      "course_pulse_enabled",
      "diver_photos_enabled",
      "self_registration_enabled",
      "waitlist_enabled",
      "past_diver_invites_enabled",
      "help_requests_enabled",
      "partner_links_enabled",
      "week_out_reminder_enabled",
      "public_conditions_enabled",
      "morning_report_enabled",
      "field_guide_enabled",
      "seat_sold_alerts_enabled",
      "private_charters_enabled",
      "public_staff_profiles_enabled",
      "computer_dives_enabled",
      "courses_enabled",
      "embeds_enabled",
      "contact_email",
      "contact_phone",
      "address_street",
      "address_locality",
      "address_region",
      "address_postal_code",
      "address_country",
      "dock_call_minutes",
      // Whether the shop runs hotel pickups: a restore must not start asking
      // divers about a pickup the shop does not offer.
      "offers_hotel_pickup",
      // How the desk takes money, so a restore still tells divers to bring
      // cash or a card. Blank when never said.
      "desk_payment",
      // The rest of the shop's dock-day rhythm (ADR
      // 20260812-configurable-dock-day-rhythm). Six numbers that describe
      // how this shop runs a day — as much the shop's own record as its
      // packing list, and re-importable as one.
      "gear_setup_minutes",
      "briefing_minutes",
      "boat_ride_minutes",
      "bottom_time_minutes",
      "surface_interval_minutes",
      // The turnaround the shop wants between departures: its
      // own operating policy, so the backup records it. No importer reads
      // `shops` columns, so a restore does not bring it back: the Move
      // panel's advice waits until it is set again in Settings.
      "min_turnaround_minutes",
      // "Crew arrive N minutes before divers" (H-20261022-crew-arrive-before-divers): the shop's own
      // operating policy, blank when the shop cleared it.
      "crew_lead_minutes",
      "review_url",
      "packing_list",
      "packing_logbook",
      "rental_items",
      "rental_pricing",
      "trip_defaults",
      // The shop's own words on every rental ticket (ADR
      // 20260815-minimal-gear-register): its text, so its
      // backup carries it.
      "rental_terms",
      // The shop's notes for Claude's reply drafts: its
      // own words, so its backup carries them.
      "reply_notes",
      // How often the shop services a customer's regulator: a policy
      // the shop chose, so a restore keeps its customers' reminders on time.
      "customer_regulator_service_months",
      // How the shop fills nitrox: its own safety policy, which
      // places the counter's O2-clean warning, so its backup records it.
      "nitrox_fill_method",
      // The shop's own emergency numbers. Exported because the bundle is
      // the backup: a shop restoring from one must come back with the
      // chamber's number on its manifests, not an empty card.
      "emergency_reference",
      // Where the shop's season starts (ADR
      // 20260904-reef-all-the-way-down, Budget rule 3). Exported because
      // it is a date the shop chose, and a restore that silently put it
      // back on 1 January would make the home's one fact of scale count
      // from a year the shop never named.
      "season_start_month",
      "season_start_day",
      // The day the shop says it is back on the water, typed beside the
      // season start in Settings. Exported for the same reason: a restore
      // must not quietly drop the date its off-season page promises.
      "reopens_on",
      // When somebody is at the desk, a window the shop chose (the
      // after-hours ping, `src/lib/messages/desk-hours.ts`). Exported for the reason
      // the season is: a restore must not quietly move the shop's hours.
      "desk_opens_minute",
      "desk_closes_minute",
      // When the shop saved those hours, which is what lets its public
      // footer print them; a restore keeps the footer as the shop left it.
      "desk_hours_confirmed_at",
      // Whether the shop asked to stay out of search engines
      // (ADR 20260813-search-listing-is-a-choice). Exported because the
      // bundle is also the *backup*: a shop that opted out and later
      // restored from one must not come back published.
      "search_listing_opt_out_at",
      "notice_text",
      "storefront_leads",
      "pick_trip_id",
      "pick_course_id",
      "welcome_text",
      "welcome_signer",
      "tagline",
      "description",
      "logo_url",
      "brand_color",
      "brand_display_font",
      "brand_hero_image_url",
      "brand_hero_image_alt",
      "shopfront_photo_urls",
      "established_year",
      "brand_badges",
      "created_at",
    ],
    rows: ({ shop }) => [
      [
        shop.name,
        shop.slug,
        shop.timezone,
        shop.defaultLocale,
        shop.currency,
        shop.taxEnabled,
        shopPricesIncludeTax(shop),
        JSON.stringify(shop.passThroughFee),
        shop.jurisdiction,
        shop.depthUnit,
        shop.requireAdultBuddyForTeens,
        shop.temperatureUnit,
        shop.hasBoatDiving,
        shop.hasShoreDiving,
        shop.hasPoolDiving,
        shop.diversPerDivemaster,
        shop.crewScheduleEnabled,
        shop.timeOffApprovalEnabled,
        shop.walletPassesEnabled,
        shop.reviewsEnabled,
        shop.dateRequestsEnabled,
        shop.lastMinuteListEnabled,
        shop.tipsEnabled,
        shop.publicYearEnabled,
        shop.safetyRecordEnabled,
        shop.padiChecksEnabled,
        shop.claudeSuggestionsEnabled,
        shop.recapAssistAutoApprove,
        shop.lostFoundEnabled,
        shop.workOrdersEnabled,
        shop.promoCodesEnabled,
        shop.divePackagesEnabled,
        shop.checkoutRecoveryEnabled,
        shop.buddyLinksEnabled,
        shop.buddyCreditCents,
        shop.buddyTeamsEnabled,
        shop.sightingsEnabled,
        shop.conservationEnabled,
        shop.coursePulseEnabled,
        shop.diverPhotosEnabled,
        shop.selfRegistrationEnabled,
        shop.waitlistEnabled,
        shop.pastDiverInvitesEnabled,
        shop.helpRequestsEnabled,
        shop.partnerLinksEnabled,
        shop.weekOutReminderEnabled,
        shop.publicConditionsEnabled,
        shop.morningReportEnabled,
        shop.fieldGuideEnabled,
        shop.seatSoldAlertsEnabled,
        shop.privateChartersEnabled,
        shop.publicStaffProfilesEnabled,
        shop.computerDivesEnabled,
        shop.coursesEnabled,
        shop.embedsEnabled,
        shop.contactEmail,
        shop.contactPhone,
        shop.addressStreet,
        shop.addressLocality,
        shop.addressRegion,
        shop.addressPostalCode,
        shop.addressCountry,
        shop.dockCallMinutes,
        shop.offersHotelPickup,
        shop.deskPayment ?? "",
        shop.gearSetupMinutes,
        shop.briefingMinutes,
        shop.boatRideMinutes,
        shop.bottomTimeMinutes,
        shop.surfaceIntervalMinutes,
        shop.minTurnaroundMinutes,
        shop.crewLeadMinutes ?? "",
        shop.reviewUrl,
        JSON.stringify(shop.packingList),
        shop.packingLogbook,
        JSON.stringify(shop.rentalItems),
        JSON.stringify(shop.rentalPricing),
        JSON.stringify(shop.tripDefaults),
        shop.rentalTerms,
        shop.replyNotes,
        shop.customerRegulatorServiceMonths,
        shop.nitroxFillMethod,
        JSON.stringify(shop.emergencyReference),
        shop.seasonStartMonth,
        shop.seasonStartDay,
        shop.reopensOn,
        shop.deskOpensMinute,
        shop.deskClosesMinute,
        shop.deskHoursConfirmedAt,
        shop.searchListingOptOutAt,
        shop.noticeText,
        shop.storefrontLeads,
        shop.pickTripId,
        shop.pickCourseId,
        shop.welcomeText,
        shop.welcomeSigner,
        shop.tagline,
        shop.description,
        shop.logoUrl,
        shop.brandColor,
        shop.brandDisplayFont,
        shop.brandHeroImageUrl,
        shop.brandHeroImageAlt,
        JSON.stringify(shop.shopfrontPhotoUrls),
        shop.establishedYear,
        JSON.stringify(shop.brandBadges),
        shop.createdAt,
      ],
    ],
    note: EXPORT_FILE_NOTES["shop.csv"],
  },
  {
    file: "boats.csv",
    header: [
      "id",
      "name",
      "capacity",
      "description",
      "photo_url",
      "certified_passengers",
      "certified_total_persons",
      "coi_expires_on",
      "inspection_due_on",
      "registration_expires_on",
      "insurance_expires_on",
      "call_sign",
      "mmsi",
      "working_channel",
      // The hull in the yard.
      "out_of_service_from",
      "out_of_service_until",
      "out_of_service_reason",
      "deleted_at",
      "created_at",
    ],
    rows: ({ boatRows }) =>
      boatRows.map((row) => [
        row.id,
        row.name,
        row.capacity,
        row.description,
        row.photoUrl,
        row.certifiedPassengers,
        row.certifiedTotalPersons,
        row.coiExpiresOn,
        row.inspectionDueOn,
        row.registrationExpiresOn,
        row.insuranceExpiresOn,
        row.callSign,
        row.mmsi,
        row.workingChannel,
        row.outOfServiceFrom,
        row.outOfServiceUntil,
        row.outOfServiceReason,
        row.deletedAt,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["boats.csv"],
  },
  {
    file: "trip_lenses.csv",
    header: ["id", "name", "slug", "created_at", "deleted_at"],
    rows: ({ tripLensRows }) =>
      tripLensRows.map((row) => [row.id, row.name, row.slug, row.createdAt, row.deletedAt]),
    note: EXPORT_FILE_NOTES["trip_lenses.csv"],
  },
];
