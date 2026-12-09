"use server";

import { defineAnswer } from "@/features/platform/server-action";
import { markShopSetupHidden } from "@/features/shop-setup/setup-facts";
import { canManageShopSettings } from "@/lib/accounts/authz";

/**
 * **Hide the setup checklist** (desk-ops-01): the owner has seen enough of it. Settings people
 * only, since it hides the group for everyone at the shop; every step stays reachable from
 * Settings.
 */
export const hideFirstRunAction = defineAnswer({
  gate: "staff",
  run: async (ctx): Promise<void> => {
    if (!canManageShopSettings(ctx.session.user.roles)) return;
    await markShopSetupHidden(ctx.db, ctx.shopId);
    ctx.revalidate(ctx.path());
  },
});
