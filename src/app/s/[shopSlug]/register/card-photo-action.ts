"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { runAssist } from "@/features/ai/assists";
import {
  CERT_SCAN_FEATURE,
  certScanCall,
  certScanFields,
  parseCardImage,
  scanCard,
} from "@/features/certifications/cert-scan";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { defineTokenAnswer, go, publicDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { SELF_DECLARED_AGENCIES, SELF_DECLARED_LEVELS } from "@/lib/people/self-registration";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

const cardImage = z
  .object({ data: z.unknown(), mediaType: z.unknown() })
  .transform(({ data, mediaType }) => parseCardImage(data, mediaType))
  .refine((image) => image !== null);

/** **The walk-up form's card photo** (`certscan`). */
export const readCardPhotoAtShopAction = defineTokenAnswer({
  // Every pass is a paid call on the shop's own cap, so both buckets fail
  // closed: a store outage reads no card, and the diver types it as before.
  door: publicDoor(z.tuple([z.string(), cardImage]), {
    limits: [
      {
        bucket: "card-scan-ip",
        config: RATE_LIMITS.cardScanByIp,
        per: "address",
        failClosed: true,
      },
      // A daily slice of the shop's monthly cap, keyed on the shop itself: the
      // public can never spend more of the staff's budget than this.
      {
        bucket: "card-scan-shop",
        config: RATE_LIMITS.cardScanByShop,
        per: ({ bound: [shopSlug] }) => shopSlug,
        spend: "once-others-allow",
        failClosed: true,
      },
    ],
    limited: () => null,
    unnamed: () => go("/"),
  }),
  closed: () => null,
  run: async ([shopSlug, image]): Promise<Record<string, string> | null> => {
    const shop = await shopBySlugCached(shopSlug);
    if (!image || !shop?.selfRegistrationEnabled) return null;
    const db = await getDb();
    // The card options in the shop's own language: the model reads the card's
    // words against these labels, and the shop's language is the likeliest match.
    const words = diverTranslator(shop.defaultLocale);
    const options = {
      agencies: SELF_DECLARED_AGENCIES,
      cards: SELF_DECLARED_LEVELS.map(
        (level) => [level, words(`course.certificationLevels.${level}`)] as const,
      ),
    };
    const value = await scanCard((model) =>
      runAssist(db, {
        shopId: shop.id,
        feature: CERT_SCAN_FEATURE,
        call: certScanCall(image, options, model),
      }),
    );
    const fields = certScanFields(value);
    const values: Record<string, string> = {};
    if (fields.agency) values.agency = fields.agency;
    if (fields.card) values.level = fields.card;
    if (fields.cardNumber) values.identifier = fields.cardNumber;
    return Object.keys(values).length > 0 ? values : null;
  },
});
