import { and, eq, exists, gt, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { cache } from "react";
import { withdrawUnspentCapabilities } from "@/db/accounts/capabilities";
import { reviewPublished } from "@/db/after-the-dive/review-published";
import type { AppDb, DbExecutor } from "@/db/client";
import { asBoolean } from "@/db/platform/sql-values";
import {
  courses,
  divePackages,
  includingRemoved,
  orders,
  peopleWithRemoved,
  type Shop,
  shops,
  tripReviews,
  trips,
} from "@/db/schema";
import type { NitroxFillMethod } from "@/lib/gear/nitrox-fill";
import type { RentalPricing } from "@/lib/gear/rentals";
import type { CustomerRegulatorServiceMonths } from "@/lib/gear/work-orders";
import type { DeskPayment } from "@/lib/money/desk-payment";
import { toEmailOrNull } from "@/lib/people/email";
import { containsPattern } from "@/lib/platform/like-pattern";
import type { SeasonStart } from "@/lib/reports/season";
import type { EmergencyReference } from "@/lib/safety/emergency-reference";
import type { ShoreAlertContact } from "@/lib/safety/shore-alert-contact";
import type { BrandBadgeCode, BrandDisplayFontCode } from "@/lib/shop-setup/brand";
import type { DepthUnit } from "@/lib/sites/depth-units";
import type { DockDayRhythm } from "@/lib/sites/diver-planning";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * The shop a public URL names, by `eq(shops.slug, slug)` alone; {@link shopIdBySlug} must refuse exactly the same rows
 * (ADR 20260912-the-public-namespace-refuses-at-the-edge). Renders use `shopBySlugCached` (`./shops-cached`).
 */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function getShopBySlug(db: AppDb, slug: string): Promise<Shop | null> {
  const [shop] = await db.select().from(shops).where(eq(shops.slug, slug)).limit(1);
  return shop ?? null;
}

/** The id alone, for `src/proxy.ts`'s edge check on every `/s/**` request; same predicate as {@link getShopBySlug}. */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function shopIdBySlug(db: AppDb, slug: string): Promise<string | null> {
  const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug)).limit(1);
  return shop?.id ?? null;
}

/**
 * Every indexable shop for the sitemap (ADR 20260813-search-listing-is-a-choice): not a demo, not opted out, and
 * with at least one published departure (ever, so a shop between seasons stays indexed).
 */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function listShopsForSitemap(db: AppDb) {
  // Whether the packages and reviews pages have anything on them
  // (diver-public-14): a package on sale, a published review.
  const packagesOnSale = db
    .select({ id: divePackages.id })
    .from(divePackages)
    .where(
      and(
        eq(divePackages.shopId, shops.id),
        isNull(divePackages.deletedAt),
        or(isNull(divePackages.validUntil), sql`${divePackages.validUntil} >= current_date`),
      ),
    );
  const publishedReviews = db
    .select({ id: tripReviews.id })
    .from(tripReviews)
    .where(and(eq(tripReviews.shopId, shops.id), reviewPublished));
  return db
    .select({
      slug: shops.slug,
      name: shops.name,
      packages: sql`${shops.divePackagesEnabled} and ${exists(packagesOnSale)}`.mapWith(asBoolean),
      reviews: sql`${shops.reviewsEnabled} and ${exists(publishedReviews)}`.mapWith(asBoolean),
      morningReport: shops.morningReportEnabled,
    })
    .from(shops)
    .where(listedShopScope(db));
}

const DIVER_PICKER_LIMIT = 50;

/** Shops on `/find-your-booking`: the listed scope, by name with the town, narrowed by query, capped at `DIVER_PICKER_LIMIT`. */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function listShopsForDiverPicker(
  db: AppDb,
  options: { query?: string; limit?: number } = {},
): Promise<{ slug: string; name: string; locality: string | null; region: string | null }[]> {
  const typed = options.query?.trim();
  const like = typed ? containsPattern(typed) : undefined;
  return db
    .select({
      slug: shops.slug,
      name: shops.name,
      locality: shops.addressLocality,
      region: shops.addressRegion,
    })
    .from(shops)
    .where(
      and(
        listedShopScope(db),
        like ? or(ilike(shops.name, like), ilike(shops.addressLocality, like)) : undefined,
      ),
    )
    .orderBy(shops.name)
    .limit(options.limit ?? DIVER_PICKER_LIMIT);
}

/** What "a listed shop" means, once: the sitemap, `llms.txt` and the diver picker all read through it. */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export function listedShopScope(db: AppDb) {
  return and(
    eq(shops.isDemo, false),
    isNull(shops.searchListingOptOutAt),
    exists(
      db
        .select({ one: trips.id })
        .from(trips)
        .where(and(eq(trips.shopId, shops.id), eq(trips.status, "scheduled"))),
    ),
  );
}

// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function getShopById(db: DbExecutor, id: string): Promise<Shop | null> {
  const [shop] = await db.select().from(shops).where(eq(shops.id, id)).limit(1);
  return shop ?? null;
}

// no-shop-ok: reads the one shop it is handed
export async function isDemoShop(db: DbExecutor, id: string): Promise<boolean> {
  return (await getShopById(db, id))?.isDemo === true;
}

/** The authenticated epoch used to reject pre-erasure offline roll-call notes. */
export async function getShopOfflineErasureEpoch(
  db: DbExecutor,
  shopId: string,
): Promise<number | null> {
  const [row] = await db
    .select({ epoch: shops.offlineErasureEpoch })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return row?.epoch ?? null;
}

/** {@link getShopById} once per render per executor: a transaction handle is its own key and reads its own snapshot. */
export const shopByIdCached = cache((db: AppDb, id: string) => getShopById(db, id));

/** Replace the packing checklist and whether it suggests a logbook (`shops.packing_logbook`). */
export async function setShopPackingList(
  db: AppDb,
  shopId: string,
  packingList: string[],
  packingLogbook: boolean,
) {
  const [shop] = await db
    .update(shops)
    .set({ packingList, packingLogbook })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/**
 * Set the zone every date and time is read and written in: existing departures are re-read at new local times, not
 * moved. The caller validates with `isValidTimeZone`, or every formatter would throw.
 */
export async function setShopTimezone(db: AppDb, shopId: string, timezone: string) {
  const [shop] = await db.update(shops).set({ timezone }).where(eq(shops.id, shopId)).returning();
  return shop ?? null;
}

/** The season start behind the home's scale fact (ADR 20260904-reef-all-the-way-down); `parseSeasonStart` and CHECKs validate. */
export async function setShopSeasonStart(db: AppDb, shopId: string, season: SeasonStart) {
  const [shop] = await db
    .update(shops)
    .set({ seasonStartMonth: season.month, seasonStartDay: season.day })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The "back on the water" date or null, read only while the board is empty (`src/features/trips/off-season.ts`). */
export async function setShopReopensOn(db: AppDb, shopId: string, reopensOn: CalendarDate | null) {
  const [shop] = await db
    .update(shops)
    .set({ reopensOn })
    .where(eq(shops.id, shopId))
    .returning({ id: shops.id });
  return shop ?? null;
}

/** The nightly sweep of passed reopen dates (before the shop's own today, in its zone); returns how many cleared. */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function clearPassedReopensOn(db: AppDb, now: Date = nowDate()): Promise<number> {
  const dated = await db
    .select({ id: shops.id, reopensOn: shops.reopensOn, zone: shops.timezone })
    .from(shops)
    .where(isNotNull(shops.reopensOn));
  const passed = dated
    .filter(
      (shop) => shop.reopensOn !== null && shop.reopensOn < calendarDateInTimezone(now, shop.zone),
    )
    .map((shop) => shop.id);
  if (passed.length === 0) return 0;
  const cleared = await db
    .update(shops)
    .set({ reopensOn: null })
    .where(inArray(shops.id, passed))
    .returning({ id: shops.id });
  return cleared.length;
}

/** Saves the shop's named per-diver pass-through fee; null disables it. */
export async function setShopPassThroughFee(
  db: AppDb,
  shopId: string,
  fee: { name: string; amountCents: number } | null,
) {
  const [shop] = await db
    .update(shops)
    .set({ passThroughFee: fee })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The trip credit a diver earns for a friend who booked on their link and dived; 0 is none. */
export async function setShopBuddyCredit(db: AppDb, shopId: string, buddyCreditCents: number) {
  const [shop] = await db
    .update(shops)
    .set({ buddyCreditCents })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The emergency reference for the offline manifest, replaced wholesale. */
export async function setShopEmergencyReference(
  db: DbExecutor,
  shopId: string,
  emergencyReference: EmergencyReference,
) {
  const [shop] = await db
    .update(shops)
    .set({ emergencyReference })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Shore contact address, consent and confirmation (H-20261014-stale-roll-call-recipients), moved together; checks refuse other shapes. */
export async function setShopShoreAlertContact(
  db: DbExecutor,
  shopId: string,
  contact: ShoreAlertContact,
) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ email: shops.shoreAlertEmail })
      .from(shops)
      .where(eq(shops.id, shopId))
      .for("no key update");
    const [shop] = await tx
      .update(shops)
      .set({
        shoreAlertEmail: contact.email,
        shoreAlertConsentAt: contact.consentAt,
        shoreAlertConsentByPersonId: contact.consentByPersonId,
        shoreAlertConfirmedAt: contact.confirmedAt,
      })
      .where(eq(shops.id, shopId))
      .returning();
    // A changed or cleared address withdraws the old one's stop links.
    if (current?.email && current.email !== contact.email) {
      await withdrawUnspentCapabilities(tx, { purpose: "shore_alert_stop", shopId });
    }
    return shop ?? null;
  });
}

/** Who recorded the shore consent, as named today, this shop only, removed staff included; null otherwise. */
export async function shoreAlertConsentRecorderName(
  db: AppDb,
  shop: { id: string; shoreAlertConsentByPersonId: string | null },
): Promise<string | null> {
  if (!shop.shoreAlertConsentByPersonId) return null;
  const [row] = await db
    .select({ name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.id, shop.shoreAlertConsentByPersonId),
        eq(peopleWithRemoved.shopId, shop.id),
      ),
    )
    .limit(1);
  return row?.name ?? null;
}

/**
 * Whether the shop has any price or order in its currency: `*_cents` never convert on a switch (ADR
 * 20260731-shop-currency), so the currency select warns. Every price counts (trips, courses, packages, deposits,
 * rentals); percentage discounts do not.
 */
export async function shopHasPricedRecords(db: AppDb, shopId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(
      and(
        eq(shops.id, shopId),
        or(
          exists(
            db
              .select({ one: trips.id })
              .from(trips)
              .where(
                and(
                  eq(trips.shopId, shopId),
                  or(gt(trips.priceCents, 0), gt(trips.depositCents, 0)),
                ),
              ),
          ),
          exists(
            db
              .select({ one: courses.id })
              .from(courses)
              .where(
                and(
                  eq(courses.shopId, shopId),
                  // Inactive courses count: their prices are one toggle from sale.
                  or(
                    gt(courses.priceCents, 0),
                    gt(courses.eLearningPriceCents, 0),
                    gt(courses.privatePriceCents, 0),
                  ),
                ),
              ),
          ),
          exists(
            db
              .select({ one: divePackages.id })
              .from(divePackages)
              .where(
                and(
                  eq(divePackages.shopId, shopId),
                  isNull(divePackages.deletedAt),
                  gt(divePackages.priceCents, 0),
                ),
              ),
          ),
          // New departures will use these amounts, so changing currency would
          // reinterpret the saved minor units even before a trip exists.
          sql`coalesce((${shops.tripDefaults}->>'depositCents')::integer, 0) > 0
            or coalesce((${shops.tripDefaults}->>'snorkelerPriceCents')::integer, 0) > 0
            or coalesce((${shops.tripDefaults}->>'riderPriceCents')::integer, 0) > 0`,
          // The rental price list is jsonb: any set, nitrox or per-piece price.
          sql`(
            (${shops.rentalPricing}->>'setCents') is not null
            or (${shops.rentalPricing}->>'nitroxCents') is not null
            or coalesce(${shops.rentalPricing}->'perItemCents', '{}'::jsonb) <> '{}'::jsonb
          )`,
          // No `isNotNull(orders.id)` beside the tenant predicate — it is the
          // primary key, so it can only ever be true.
          exists(db.select({ one: orders.id }).from(orders).where(eq(orders.shopId, shopId))),
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Stamp that the shop confirmed its derived units, completing that setup step. */
export async function markShopUnitsConfirmed(db: DbExecutor, shopId: string, now = nowDate()) {
  const [shop] = await db
    .update(shops)
    .set({ unitsConfirmedAt: now })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Set the whole dock-day rhythm at once (src/lib/sites/diver-planning.ts): beats are clamped against the arrival call. */
export async function setShopDockDayRhythm(db: DbExecutor, shopId: string, rhythm: DockDayRhythm) {
  const [shop] = await db.update(shops).set(rhythm).where(eq(shops.id, shopId)).returning();
  return shop ?? null;
}

/** Crew lead minutes (H-20261022-crew-arrive-before-divers) or null; `parseCrewLeadMinutes` and the CHECK share bounds. */
export async function setShopCrewLead(db: DbExecutor, shopId: string, minutes: number | null) {
  const [shop] = await db
    .update(shops)
    .set({ crewLeadMinutes: minutes })
    .where(eq(shops.id, shopId))
    .returning({ id: shops.id, crewLeadMinutes: shops.crewLeadMinutes });
  return shop ?? null;
}

/** Minimum turnaround for the Move panel's advice; `parseMinTurnaroundMinutes` and the CHECK share bounds. */
export async function setShopMinTurnaround(db: DbExecutor, shopId: string, minutes: number) {
  const [shop] = await db
    .update(shops)
    .set({ minTurnaroundMinutes: minutes })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** How the desk takes money, or null; read wherever a seat is "due at the shop". */
export async function setShopDeskPayment(
  db: DbExecutor,
  shopId: string,
  deskPayment: DeskPayment | null,
) {
  const [shop] = await db
    .update(shops)
    .set({ deskPayment })
    .where(eq(shops.id, shopId))
    .returning({ id: shops.id, deskPayment: shops.deskPayment });
  return shop ?? null;
}

/** Locks the shop row and reads its depth unit, for a switch that must not race another. */
export async function lockShopDepthUnit(tx: DbExecutor, shopId: string) {
  const [shop] = await tx
    .select({ depthUnit: shops.depthUnit })
    .from(shops)
    .where(eq(shops.id, shopId))
    .for("no key update");
  return shop?.depthUnit ?? null;
}

/** Metres or feet, presentation only: stored depths stay canonical metres. */
export async function setShopDepthUnit(db: DbExecutor, shopId: string, unit: DepthUnit) {
  const [shop] = await db
    .update(shops)
    .set({ depthUnit: unit })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** One-tap buddy policy only; it does not change boarding or admission. */
export async function setShopJuniorBuddyPolicy(db: DbExecutor, shopId: string, required: boolean) {
  await db.update(shops).set({ requireAdultBuddyForTeens: required }).where(eq(shops.id, shopId));
}

/** Celsius or Fahrenheit, presentation only and independent of the depth unit. */
export async function setShopTemperatureUnit(
  db: DbExecutor,
  shopId: string,
  unit: TemperatureUnit,
) {
  const [shop] = await db
    .update(shops)
    .set({ temperatureUnit: unit })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The Rentals page's whole save in one UPDATE; omitted optional settings stay as stored. Validated by the route. */
export async function recordShopRentals(
  db: DbExecutor,
  shopId: string,
  write: {
    rentalItems: string[];
    rentalPricing: RentalPricing;
    rentalTerms: string | null;
    customerRegulatorServiceMonths?: CustomerRegulatorServiceMonths;
    nitroxFillMethod?: NitroxFillMethod;
  },
) {
  const [shop] = await db
    .update(shops)
    .set({
      rentalItems: write.rentalItems,
      rentalPricing: write.rentalPricing,
      rentalTerms: write.rentalTerms,
      ...(write.customerRegulatorServiceMonths !== undefined
        ? { customerRegulatorServiceMonths: write.customerRegulatorServiceMonths }
        : {}),
      ...(write.nitroxFillMethod !== undefined ? { nitroxFillMethod: write.nitroxFillMethod } : {}),
    })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The public front-desk address; empty clears it. A different address clears its confirmation. */
export async function setShopContact(
  db: AppDb,
  shopId: string,
  contact: { contactEmail: string; contactPhone: string },
) {
  const contactEmail = toEmailOrNull(contact.contactEmail);
  const [shop] = await db
    .update(shops)
    .set({
      contactEmail,
      contactPhone: contact.contactPhone.trim() || null,
      contactEmailConfirmedAt:
        contactEmail === null
          ? null
          : sql`case when ${shops.contactEmail} = ${contactEmail} then ${shops.contactEmailConfirmedAt} else null end`,
    })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Replace the business address whole: omitted fields become null, blanks clear. */
export async function setShopAddress(
  db: AppDb,
  shopId: string,
  address: {
    addressStreet?: string | null;
    addressLocality?: string | null;
    addressRegion?: string | null;
    addressPostalCode?: string | null;
    addressCountry?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
) {
  const clean = (value: string | null | undefined) => value?.trim() || null;
  const [shop] = await db
    .update(shops)
    .set({
      addressStreet: clean(address.addressStreet),
      addressLocality: clean(address.addressLocality),
      addressRegion: clean(address.addressRegion),
      addressPostalCode: clean(address.addressPostalCode),
      addressCountry: clean(address.addressCountry),
      latitude: address.latitude ?? null,
      longitude: address.longitude ?? null,
    })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Search listing on or off: off stamps `search_listing_opt_out_at` (sitemap and noindex; ADR 20260813-search-listing-is-a-choice). */
export async function setShopSearchListing(
  db: AppDb,
  shopId: string,
  listed: boolean,
  now: Date = nowDate(),
) {
  const [shop] = await db
    .update(shops)
    .set({ searchListingOptOutAt: listed ? null : now })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Records that this demo's visitor closed the "Start here" strip, so it never returns. */
export async function dismissDemoStarts(db: AppDb, shopId: string, now: Date = nowDate()) {
  await db
    .update(shops)
    .set({ demoStartsDismissedAt: now })
    .where(and(eq(shops.id, shopId), eq(shops.isDemo, true)));
}

/** Where review requests send divers; empty skips the ask (ADR 20260726-post-trip-review-request). */
export async function setShopReviewUrl(db: AppDb, shopId: string, reviewUrl: string) {
  const [shop] = await db
    .update(shops)
    .set({ reviewUrl: reviewUrl.trim() || null })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** The divemaster ratio target and whether days off wait for approval. */
export async function setShopDiversPerDivemaster(
  db: AppDb,
  shopId: string,
  diversPerDivemaster: number,
  timeOffApprovalEnabled?: boolean,
) {
  const [shop] = await db
    .update(shops)
    .set({
      diversPerDivemaster,
      ...(timeOffApprovalEnabled === undefined ? {} : { timeOffApprovalEnabled }),
    })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Replace the photo strip only if it still reads `expected`, so a slower concurrent save loses cleanly. */
export async function replaceShopfrontPhotos(
  db: AppDb,
  shopId: string,
  expected: string[],
  next: string[],
): Promise<boolean> {
  const updated = await db
    .update(shops)
    .set({ shopfrontPhotoUrls: next })
    .where(
      and(
        eq(shops.id, shopId),
        sql`${shops.shopfrontPhotoUrls} = ${JSON.stringify(expected)}::jsonb`,
      ),
    )
    .returning({ id: shops.id });
  return updated.length > 0;
}

export async function setShopProfile(
  db: AppDb,
  shopId: string,
  profile: {
    noticeText?: string | null;
    storefrontLeads?: "schedule" | "courses";
    welcomeText?: string | null;
    welcomeSigner?: string | null;
    tagline?: string | null;
    description?: string | null;
    logoUrl?: string | null;
    /** Harbor's brand fields (ADR 20260901-diveday-reimagined, decision 2). */
    brandColor?: string | null;
    brandDisplayFont?: BrandDisplayFontCode | null;
    brandHeroImageUrl?: string | null;
    brandHeroImageAlt?: string | null;
    establishedYear?: number | null;
    brandBadges?: BrandBadgeCode[];
  },
) {
  const clean = (value: string | null | undefined) => value?.trim() || null;
  const [shop] = await db
    .update(shops)
    .set({
      ...(profile.noticeText !== undefined ? { noticeText: clean(profile.noticeText) } : {}),
      ...(profile.storefrontLeads !== undefined
        ? { storefrontLeads: profile.storefrontLeads }
        : {}),
      ...(profile.welcomeText !== undefined ? { welcomeText: clean(profile.welcomeText) } : {}),
      ...(profile.welcomeSigner !== undefined
        ? { welcomeSigner: clean(profile.welcomeSigner) }
        : {}),
      ...(profile.tagline !== undefined ? { tagline: clean(profile.tagline) } : {}),
      ...(profile.description !== undefined ? { description: clean(profile.description) } : {}),
      ...(profile.logoUrl !== undefined ? { logoUrl: clean(profile.logoUrl) } : {}),
      ...(profile.brandColor !== undefined ? { brandColor: clean(profile.brandColor) } : {}),
      ...(profile.brandDisplayFont !== undefined
        ? { brandDisplayFont: profile.brandDisplayFont }
        : {}),
      ...(profile.brandHeroImageUrl !== undefined
        ? { brandHeroImageUrl: clean(profile.brandHeroImageUrl) }
        : {}),
      ...(profile.brandHeroImageAlt !== undefined
        ? { brandHeroImageAlt: clean(profile.brandHeroImageAlt) }
        : {}),
      ...(profile.establishedYear !== undefined
        ? { establishedYear: profile.establishedYear }
        : {}),
      ...(profile.brandBadges !== undefined ? { brandBadges: profile.brandBadges } : {}),
    })
    .where(eq(shops.id, shopId))
    .returning();
  return shop ?? null;
}

/** Save the starting terms for newly created departures. Existing trips are unchanged. */
export async function setShopTripDefaults(
  db: AppDb,
  shopId: string,
  defaults: import("@/lib/trips/trip-defaults").TripDefaults,
) {
  await db.update(shops).set({ tripDefaults: defaults }).where(eq(shops.id, shopId));
}
