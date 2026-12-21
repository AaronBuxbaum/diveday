import type { PhaseRecordContext } from "@/app/shop/[shopSlug]/trips/[id]/_components/phases/WaterPhase";
import type { Shop } from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { staffSession } from "@/test/staff-session";

export function aPhaseRecord(shopOverrides: Partial<Shop> = {}): PhaseRecordContext {
  const shop = aShop(shopOverrides);
  return {
    context: {
      db: EMPTY_DB,
      shop,
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: "person-1" }),
    },
    tripId: "trip-1",
    locale: "en-US",
    t: staffTranslator("en-US"),
  };
}
