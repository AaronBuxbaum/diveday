"use server";

import { defineAnswer } from "@/features/platform/server-action";
import { markShopSetupHidden } from "@/features/shop-setup/setup-facts";
import { can } from "@/lib/accounts/authz";

/** **Hide the setup checklist** (desk-ops-01): the owner has seen enough of it. */
export const hideFirstRunAction = defineAnswer({
  gate: "staff",
  run: async (ctx): Promise<void> => {
    if (!can(ctx.session.user.roles, "manageShopSettings")) return;
    await markShopSetupHidden(ctx.db, ctx.shopId);
    ctx.revalidate(ctx.path());
  },
});
