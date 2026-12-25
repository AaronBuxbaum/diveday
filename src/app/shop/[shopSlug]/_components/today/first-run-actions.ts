"use server";

import { defineAnswer } from "@/features/platform/server-action";
import { markShopSetupHidden } from "@/features/shop-setup/setup-facts";
import { hideFirstRunGate } from "./today-gates";

/** **Hide the setup checklist** (desk-ops-01): the owner has seen enough of it. */
export const hideFirstRunAction = defineAnswer({
  gate: "staff",
  weighs: hideFirstRunGate,
  run: async (ctx): Promise<void> => {
    if (!(await ctx.allowed())) return;
    await markShopSetupHidden(ctx.db, ctx.shopId);
    ctx.revalidate(ctx.path());
  },
});
