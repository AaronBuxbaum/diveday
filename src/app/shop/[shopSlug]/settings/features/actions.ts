"use server";

import {
  canPersonManagePaymentSettings,
  canPersonManageShopSettings,
  canPersonManageStaffAccounts,
} from "@/db/accounts/authz";
import { setShopSwitches } from "@/db/shop-setup/shop-switches";
import { defineAction, land } from "@/features/platform/server-action";
import type { FeatureRowGate } from "./feature-rows";
import { planFeatureSave } from "./save-plan";

/** **Saves the Features page, every switch at once** (one Save). */
export const saveFeaturesAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const session = ctx.session;
    const { shopId, personId } = session.user;
    const page = ctx.path("settings", "features");
    const db = ctx.db;

    if (!(await canPersonManageShopSettings(db, shopId, personId))) {
      const settings = ctx.path("settings");
      return land(settings, "not-authorized");
    }
    const gates = new Set<FeatureRowGate>(["settings"]);
    if (await canPersonManagePaymentSettings(db, shopId, personId)) gates.add("payments");
    if (await canPersonManageStaffAccounts(db, shopId, personId)) gates.add("team");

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
