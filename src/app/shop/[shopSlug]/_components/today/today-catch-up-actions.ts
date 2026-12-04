"use server";

import { revalidatePath } from "next/cache";
import { requireShopSurface } from "@/features/accounts/session";
import { acknowledgeTodayCatchUp, initializeTodayCatchUp } from "@/features/day/today-catch-up";
import { verifyTodayCatchUp } from "@/features/day/today-catch-up-token";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";

export async function markTodayCatchUp(
  shopSlug: string,
  mode: "initialize" | "ack",
  token: string,
): Promise<void> {
  const { db, shop, session } = await requireShopSurface(shopSlug);
  const now = nowDate();
  const input = { shopId: shop.id, personId: session.user.personId, timeZone: shop.timezone, now };
  const eventIds = verifyTodayCatchUp(token, {
    shopId: shop.id,
    personId: input.personId,
    dayStart: shopDayBounds(now, shop.timezone).from.toISOString(),
    mode,
  });
  if (!eventIds) return;
  if (mode === "initialize") await initializeTodayCatchUp(db, { ...input, eventIds });
  else {
    await acknowledgeTodayCatchUp(db, { ...input, eventIds });
    revalidatePath(`/shop/${shop.slug}`);
  }
}
