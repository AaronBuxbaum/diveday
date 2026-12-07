"use server";

import { recordLastDive } from "@/features/people/last-dive";
import { defineAction, land } from "@/features/platform/server-action";
import { nowDate } from "@/lib/time/clock";
import { backTo, diverBound, requireDiverActionContext } from "./action-helpers";

/**
 * Save or clear a diver's last dive anywhere (ADR 20261023-last-known-dive).
 * Any staff member on the record may: it is a fact somebody read off a
 * logbook at the counter, and it gates nothing. The rules are the writer's
 * (`recordLastDive`); this only routes its answer back to the row.
 */
export const saveLastDiveAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const context = await requireDiverActionContext(
      ctx,
      personId,
      "not-authorized-last-dive",
      "last-dive",
    );
    const { base, db, staff } = context;
    const raw = ctx.form.get("lastDiveOn");
    const clear = ctx.form.get("intent") === "clear";
    const on = clear ? null : typeof raw === "string" ? raw.trim() : "";
    if (on === "") return land(backTo(base, "last-dive-invalid", "last-dive"));
    const outcome = await recordLastDive(db, {
      shopId: staff.user.shopId,
      personId: context.personId,
      on,
      now: nowDate(),
    });
    const notice = outcome.ok
      ? clear
        ? "last-dive-cleared"
        : outcome.laterWithShop
          ? "last-dive-saved-later-known"
          : "last-dive-saved"
      : outcome.reason === "future"
        ? "last-dive-future"
        : "last-dive-invalid";
    return land(backTo(base, notice, "last-dive"));
  },
});
