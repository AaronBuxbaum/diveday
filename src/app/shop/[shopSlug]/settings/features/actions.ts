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

/**
 * **Saves the Features page, every switch at once** (one Save). The page is shop settings, so a
 * reader who may not manage
 * them is refused whole. Past that, each row keeps its own gate, re-checked
 * here against live roles: a row is written only when the page drew it and the
 * reader passes its gate now, and every other column is left as it was
 * (`planFeatureSave`). Only the switches move, plus the notes for AI when the
 * page drew their box: the divemaster target and every other value setting
 * stay, and turning a feature off deletes nothing it wrote
 * (`shop-features.ts`). All three kinds of diving off refuses the whole save,
 * the notes included. The write is scoped by the session's shop, never a
 * posted one.
 */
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
