"use server";

import { setShopSwitches } from "@/db/shop-setup/shop-switches";
import { defineAction, land } from "@/features/platform/server-action";
import { FEATURE_ROW_GATES, SETTINGS_GATE } from "../action-gates";
import type { FeatureRowGate } from "./feature-rows";
import { planFeatureSave } from "./save-plan";

/** **Saves the Features page, every switch at once** (one Save). */
export const saveFeaturesAction = defineAction({
  gate: [SETTINGS_GATE],
  weighsEach: FEATURE_ROW_GATES,
  run: async (ctx, _input) => {
    const { db, shopId } = ctx;
    const page = ctx.path("settings", "features");
    const gates = new Set<FeatureRowGate>(["settings"]);
    if (await ctx.allows("payments")) gates.add("payments");
    if (await ctx.allows("team")) gates.add("team");

    const plan = planFeatureSave(ctx.form, gates);
    // Only a hand-built post names no row; it gets the page back unchanged.
    if (plan.kind === "nothing") return land(page);
    if (plan.kind === "diving-options-none") {
      return land(page, "diving-options-none");
    }
    await setShopSwitches(db, shopId, plan.switches);
    return land(page, "feature-saved");
  },
});
