"use server";

import { defineAction, land } from "@/features/platform/server-action";
import { deleteSafetyDrill, recordSafetyDrill } from "@/features/safety/safety-drills";
import { shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { drillLogGate } from "./safety-gates";

/**
 * **The drill log's two acts**: log a drill, delete one (softly). The writer re-checks the Safety
 * tab's gate, the date, the kind and every person named; nothing posted is believed.
 */

/** Both acts land on the Drills tab, where the form and the log are. */
function drillsPage(slug: string): string {
  return `${shopPath(slug, "safety", "drills")}#drills`;
}

export const recordSafetyDrillAction = defineAction({
  gate: "staff",
  asks: drillLogGate,
  run: async (ctx, _input) => {
    const session = ctx.session;
    const page = drillsPage(session.user.shopSlug);
    if (!(await ctx.allowed())) return ctx.refuse(page);
    const participantIds = ctx.form
      .getAll("participant")
      .flatMap((value) => (typeof value === "string" && uuidParam(value) ? [value] : []));
    const note = ctx.form.get("note");
    const outcome = await recordSafetyDrill(ctx.db, {
      shopId: session.user.shopId,
      recordedByPersonId: session.user.personId,
      kind: String(ctx.form.get("kind") ?? ""),
      heldOn: String(ctx.form.get("heldOn") ?? ""),
      note: typeof note === "string" ? note : null,
      participantIds,
    });
    return land(page, outcome.ok ? "drill-logged" : "drill-invalid");
  },
});

export const deleteSafetyDrillAction = defineAction({
  gate: "staff",
  asks: drillLogGate,
  run: async (ctx, _input) => {
    const session = ctx.session;
    const page = drillsPage(session.user.shopSlug);
    if (!(await ctx.allowed())) return ctx.refuse(page);
    const drillId = uuidParam(String(ctx.form.get("drillId") ?? ""));
    const deleted = drillId
      ? await deleteSafetyDrill(ctx.db, {
          shopId: session.user.shopId,
          personId: session.user.personId,
          drillId,
        })
      : false;
    return land(page, deleted ? "drill-deleted" : "drill-invalid");
  },
});
