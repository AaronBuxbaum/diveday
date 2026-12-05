"use server";

import { revalidatePath } from "next/cache";
import { requireShopSurface } from "@/features/accounts/session";
import { markShopSetupHidden } from "@/features/shop-setup/setup-facts";
import { canManageShopSettings } from "@/lib/accounts/authz";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * **Hide the setup checklist** (desk-ops-01): the owner has seen enough of it. Settings people
 * only, since it hides the group for everyone at the shop; every step stays reachable from
 * Settings.
 */
export async function hideFirstRunAction(shopSlug: string) {
  const { db, shop, session } = await requireShopSurface(shopSlug);
  if (!canManageShopSettings(session.user.roles)) return;
  await markShopSetupHidden(db, shop.id);
  revalidatePath(shopPath(shopSlug));
}
