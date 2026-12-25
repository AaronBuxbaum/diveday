import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { DIVE_PACKAGE_ENTITLEMENTS_CSV, shopFile } from "./shared-files";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

export const CATALOG_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "dive_packages.csv",
    header: [
      "id",
      "name",
      "dive_count",
      "price_cents",
      "scope",
      "valid_until",
      "deleted_at",
      "created_by_person_id",
      "created_at",
    ],
    rows: ({ divePackageRows }) =>
      divePackageRows.map((row) => [
        row.id,
        row.name,
        row.diveCount,
        row.priceCents,
        row.scope,
        row.validUntil,
        row.deletedAt,
        row.createdByPersonId,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["dive_packages.csv"],
  },
  shopFile(DIVE_PACKAGE_ENTITLEMENTS_CSV),
  {
    file: "shop_promo_codes.csv",
    header: [
      "id",
      "code",
      "description",
      "discount_percent",
      "discount_amount_cents",
      "scope",
      "status",
      "starts_at",
      "expires_at",
      "max_redemptions",
      "created_by_person_id",
      "created_at",
    ],
    rows: ({ promoCodeRows }) =>
      promoCodeRows.map((row) => [
        row.id,
        row.code,
        row.description,
        row.discountPercent,
        row.discountAmountCents,
        row.scope,
        row.status,
        row.startsAt,
        row.expiresAt,
        row.maxRedemptions,
        row.createdByPersonId,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["shop_promo_codes.csv"],
  },
  {
    file: "courses.csv",
    header: [
      "id",
      "title",
      "agency",
      "slug",
      "description",
      "source_template_slug",
      "source_template_version",
      "source_template_snapshot",
      "summary",
      "overview",
      "price_cents",
      "e_learning_price_cents",
      "private_price_cents",
      "minimum_certification_level",
      "certifies_level",
      "minimum_age",
      "duration_text",
      "group_size_text",
      "prerequisite_note",
      "includes",
      "excludes",
      "schedule_days",
      "faqs",
      "learning_materials",
      "hero_image_url",
      "hero_image_alt",
      "gallery_photos",
      "is_active",
      "is_intro_course",
      "nitrox_compatible",
      "included_rental_kinds",
      "included_personal_gear",
      "created_at",
    ],
    rows: ({ courseRows }) =>
      courseRows.map((row) => [
        row.id,
        row.title,
        row.agency,
        row.slug,
        row.description,
        row.sourceTemplateSlug,
        row.sourceTemplateVersion,
        JSON.stringify(row.sourceTemplateSnapshot),
        row.summary,
        row.overview,
        row.priceCents,
        row.eLearningPriceCents,
        row.privatePriceCents,
        row.minimumCertificationLevel,
        row.certifiesLevel,
        row.minimumAge,
        row.durationText,
        row.groupSizeText,
        row.prerequisiteNote,
        JSON.stringify(row.includes),
        JSON.stringify(row.excludes),
        JSON.stringify(row.scheduleDays),
        JSON.stringify(row.faqs),
        JSON.stringify(row.learningMaterials),
        row.heroImageUrl,
        row.heroImageAlt,
        JSON.stringify(row.galleryPhotos),
        row.isActive,
        row.isIntroCourse,
        row.nitroxCompatible,
        JSON.stringify(row.includedRentalKinds),
        JSON.stringify(row.includedPersonalGear),
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["courses.csv"],
  },
  {
    // The shop's own words, drafted and edited by its staff: nothing drafts
    // them again on a restore. The digest that pins each to its original stays
    // out (security review L3, N2); an importer recomputes it from the original.
    file: "shop_text_translations.csv",
    header: ["subject_kind", "subject_id", "field", "locale", "text", "updated_at"],
    rows: ({ shopTextTranslationRows }) =>
      shopTextTranslationRows.map((row) => [
        row.subjectKind,
        row.subjectId,
        row.field,
        row.locale,
        row.text,
        row.updatedAt,
      ]),
    note: EXPORT_FILE_NOTES["shop_text_translations.csv"],
  },
];

export const DIVE_SITE_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "dive_sites.csv",
    header: [
      "id",
      "name",
      "location_name",
      "description",
      "difficulty_level",
      // true, false, or empty for "the shop has not said".
      "snorkel_suitable",
      "depth_range",
      "depth_min_meters",
      "max_depth_meters",
      "expected_bottom_time_minutes",
      "current_note",
      "dive_plan",
      "conservation_note",
      "fit_tone",
      "fit_note",
      "field_guide_tips_heading",
      "marine_life",
      "marine_life_description",
      "landmarks",
      "minimum_certification_level",
      "required_specialties",
      "requires_nitrox",
      "forecast_latitude",
      "forecast_longitude",
      "tide_station_id",
      // Whether the shop has said it meant that station even though it
      // sits further from the site than the editor's own threshold
      //. It travels with the id it answers: restored
      // without it, a genuinely remote site starts prompting again.
      "tide_station_confirmed",
      "tide_preference",
      "satellite_image_url",
      "route_image_url",
      "route_points",
      "route_label",
      "route_note",
      "route_zoom",
      "image_urls",
      // The shop's own staff-only note about running this site, and who
      // wrote it. It never reached a diver, and it travels
      // with the site for the same reason the drawn route does.
      "planning_note",
      "planning_note_at",
      "planning_note_by_person_id",
      // A site closed for a while.
      "closed_from",
      "closed_until",
      "closure_reason",
      "deleted_at",
      "created_at",
    ],
    rows: ({ siteRows }) =>
      siteRows.map((row) => [
        row.id,
        row.name,
        row.locationName,
        row.description,
        // The code, not the legacy free text beside it: `difficulty_level`
        // is what the app reads and what the shop chose (ADR
        // 20260813-dive-site-difficulty-is-a-code). The column keeps its
        // three stable values, so a destination system can map them.
        row.difficultyLevel,
        row.snorkelSuitable,
        row.depthRange,
        row.depthMinMeters,
        row.maxDepthMeters,
        row.expectedBottomTimeMinutes,
        row.currentNote,
        row.divePlan,
        row.conservationNote,
        row.fitTone,
        row.fitNote,
        row.fieldGuideTipsHeading,
        row.marineLife,
        row.marineLifeDescription,
        JSON.stringify(row.landmarks),
        row.minimumCertificationLevel,
        row.requiredSpecialties.join("; "),
        row.requiresNitrox,
        row.forecastLatitude,
        row.forecastLongitude,
        row.tideStationId,
        row.tideStationConfirmed,
        row.tidePreference,
        row.satelliteImageUrl,
        row.routeImageUrl,
        // The drawn route travels with the site, so a
        // shop that exports and re-imports really does keep the line it
        // drew (`src/features/sites/dive-sites/dive-site-import.store.ts`). The four columns go together
        // or not at all: the waypoints are positions on a frame at a zoom,
        // so restoring them without the coordinates and zoom two columns
        // over draws a line over the wrong water, which is a briefing
        // saying something false rather than saying nothing. The importer
        // refuses the row on exactly that pairing.
        JSON.stringify(row.routePoints),
        row.routeLabel,
        row.routeNote,
        row.routeZoom,
        JSON.stringify(row.imageUrls),
        row.planningNote,
        row.planningNoteAt,
        row.planningNoteByPersonId,
        row.closedFrom,
        row.closedUntil,
        row.closureReason,
        row.deletedAt,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["dive_sites.csv"],
  },
  {
    file: "dive_site_creatures.csv",
    header: [
      "id",
      "dive_site_id",
      "dive_site_name",
      "position",
      "name",
      "kind",
      "description",
      "preparation_tip",
      "image_url",
      "catalog_slug",
    ],
    // A row stores a catalog slug and a position; the words are
    // DiveDay's and belong to no row (ADR
    // 20260813-marine-life-is-diveday-copy). They are resolved here in
    // the shop's own default language rather than left blank, because a
    // bundle of ninety-three slugs is not a thing a person can read, and
    // this file is what a shop opens in a spreadsheet. `catalog_slug` is
    // the column to reconcile against; the rest is a rendering.
    //
    // Iterated over the *rows* rather than over the resolved cards, so a
    // row DiveDay has no words for still appears with its id, its site
    // and its position. The briefing skips such a row; an export must
    // not. A shop's data-out bundle is the one place where "we dropped
    // something and said nothing" is the worst possible behaviour --
    // this file is what a shop reconciles against when it leaves.
    rows: ({ siteName, creatureRows, cardById }) =>
      creatureRows.map((row) => {
        const card = cardById.get(row.id);
        return [
          row.id,
          row.diveSiteId,
          siteName.get(row.diveSiteId),
          row.position,
          card?.name,
          card?.kind,
          card?.description,
          card?.preparationTip,
          card?.imageUrl,
          row.catalogSlug,
        ];
      }),
    note: EXPORT_FILE_NOTES["dive_site_creatures.csv"],
  },
];
