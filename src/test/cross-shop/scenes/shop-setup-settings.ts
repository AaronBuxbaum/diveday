import { eq, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { courses, divePackages, orders, shops, tripsWithDeleted } from "@/db/schema";
import { setShopSwitches, shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import {
  forgetTranslationsOf,
  readTranslations,
  recordTranslation,
  translatableOriginal,
  withTranslatedFields,
} from "@/db/shop-setup/shop-text-translations";
import {
  getShopOfflineErasureEpoch,
  recordShopRentals,
  replaceShopfrontPhotos,
  setShopContact,
  setShopCrewLead,
  setShopEmergencyReference,
  setShopPackingList,
  setShopProfile,
  setShopReopensOn,
  setShopReviewUrl,
  setShopShoreAlertContact,
  setShopTimezone,
  setShopTripDefaults,
  shopHasPricedRecords,
  shoreAlertConsentRecorderName,
} from "@/db/shop-setup/shops";
import { EMPTY_RENTAL_PRICING } from "@/lib/gear/rentals";
import { toEmail } from "@/lib/people/email";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { EMPTY_TRIP_DEFAULTS } from "@/lib/trips/trip-defaults";
import type { Caller, ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const ORIGINAL = "A slow drift along the wall.";

async function settled(db: AppDb, a: ShopA) {
  await db
    .update(shops)
    .set({ offlineErasureEpoch: 7, tipsEnabled: false })
    .where(eq(shops.id, a.shopId));
  await recordTranslation(
    db,
    a.shopId,
    { kind: "trip", id: a.tripId, field: "description" },
    { text: "Una deriva lenta junto a la pared.", original: ORIGINAL, translatedFrom: "" },
  );
}

async function unpricedNeighbor(db: AppDb, _a: ShopA, b: Caller) {
  await db.execute(sql`set local session_replication_role = replica`);
  await db.delete(orders).where(eq(orders.shopId, b.shopId));
  await db.delete(divePackages).where(eq(divePackages.shopId, b.shopId));
  await db
    .update(courses)
    .set({ priceCents: 0, eLearningPriceCents: 0, privatePriceCents: 0 })
    .where(eq(courses.shopId, b.shopId));
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: 0, depositCents: 0 })
    .where(eq(tripsWithDeleted.shopId, b.shopId));
  await db
    .update(shops)
    .set({ tripDefaults: EMPTY_TRIP_DEFAULTS, rentalPricing: EMPTY_RENTAL_PRICING })
    .where(eq(shops.id, b.shopId));
}

export const SHOP_SETUP_SETTING_SCENES: readonly Scene[] = [
  scene(unpricedNeighbor, ({ shopId }) => [call(shopHasPricedRecords, shopId)]),
  scene(settled, ({ shopId, staffId, now }, _arranged, a) => {
    const subject = { kind: "trip" as const, id: a.tripId, field: "description" };
    return [
      call(shopHasFeatureOn, shopId, "tips"),
      call(getShopOfflineErasureEpoch, shopId),
      call(readTranslations, shopId, "trip", [a.tripId]),
      call(translatableOriginal, shopId, "trip", a.tripId, "description"),
      call(withTranslatedFields, {
        shop: { id: shopId, defaultLocale: "en-US" },
        locale: "es-ES",
        kind: "trip",
        row: { id: a.tripId, description: ORIGINAL },
        fields: ["description"],
      }),
      call(recordTranslation, shopId, subject, {
        text: "Otra deriva.",
        original: ORIGINAL,
        translatedFrom: "",
      }),
      call(forgetTranslationsOf, shopId, "trip", a.tripId),
      call(setShopSwitches, shopId, { tipsEnabled: true }),
      call(setShopPackingList, shopId, ["Swept towel"], true),
      call(setShopTimezone, shopId, "Pacific/Palau"),
      call(setShopReopensOn, shopId, "2027-03-01"),
      call(setShopEmergencyReference, shopId, {
        ...EMPTY_EMERGENCY_REFERENCE,
        vessel: "Swept vessel",
      }),
      call(setShopShoreAlertContact, shopId, {
        email: toEmail("ashore@example.com"),
        consentAt: now,
        consentByPersonId: staffId,
        confirmedAt: null,
      }),
      call(recordShopRentals, shopId, {
        rentalItems: [],
        rentalPricing: EMPTY_RENTAL_PRICING,
        rentalTerms: "Swept terms",
      }),
      call(setShopContact, shopId, {
        contactEmail: "desk@example.com",
        contactPhone: "+13055550188",
      }),
      call(setShopReviewUrl, shopId, "https://reviews.example/swept"),
      call(replaceShopfrontPhotos, shopId, a.shop.shopfrontPhotoUrls, [
        "https://media.example/front.jpg",
      ]),
      call(setShopTripDefaults, shopId, { ...EMPTY_TRIP_DEFAULTS, minimumBookings: 3 }),
      call(setShopCrewLead, shopId, 75),
      call(setShopProfile, shopId, { tagline: "Swept tagline" }),
    ];
  }),
  scene(
    (db, a) =>
      setShopShoreAlertContact(db, a.shopId, {
        email: toEmail("ashore@example.com"),
        consentAt: a.now,
        consentByPersonId: a.staffId,
        confirmedAt: null,
      }),
    ({ shopId }, _arranged, a) => [
      call(shoreAlertConsentRecorderName, {
        id: shopId,
        shoreAlertConsentByPersonId: a.staffId,
      }),
    ],
  ),
];
