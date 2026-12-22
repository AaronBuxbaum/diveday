"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { recordDiverOwnContact } from "@/features/accounts/diver-profile";
import { currentDiver } from "@/features/accounts/diver-sign-in";
import { defineTokenAction, go, publicDoor } from "@/features/platform/token-action";
import { publicProfilePath, publicSignInPath } from "@/lib/public-site/public-routes";

const contactForm = z.object({
  phone: z.string().trim().max(40),
  emergencyContactName: z.string().trim().max(120),
  emergencyContactPhone: z.string().trim().max(40),
});

/** The signed-in diver corrects their phone and emergency contact; the session names whose. */
export const saveDiverContactAction = defineTokenAction({
  door: publicDoor(z.string(), { limits: "nothing-to-guard" }),
  run: async (shopSlug, _input, { form: formData }) => {
    const db = await getDb();
    const shop = await getShopBySlug(db, shopSlug);
    const diver = shop ? await currentDiver(db, shop.id) : null;
    if (!shop || !diver) return go(publicSignInPath(shopSlug));
    const parsed = contactForm.safeParse({
      phone: formData.get("phone") ?? "",
      emergencyContactName: formData.get("emergencyContactName") ?? "",
      emergencyContactPhone: formData.get("emergencyContactPhone") ?? "",
    });
    if (!parsed.success) return go(`${publicProfilePath(shopSlug)}?error=pair#details`);
    const outcome = await recordDiverOwnContact(db, {
      shopId: shop.id,
      personId: diver.personId,
      ...parsed.data,
    });
    return go(
      `${publicProfilePath(shopSlug)}?${outcome === "saved" ? "saved=1" : "error=pair"}#details`,
    );
  },
});
