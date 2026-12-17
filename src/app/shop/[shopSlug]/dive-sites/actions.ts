"use server";

import { defineAction, land } from "@/features/platform/server-action";
import { importTemplateFromForm } from "./site-forms";
import { SITE_EDITOR } from "./site-gate";

/** Copy a DiveDay catalog template into the session's own shop and open the new site. */
export const importDiveSiteTemplateAction = defineAction({
  gate: [SITE_EDITOR],
  run: async (ctx, _input) => {
    const back = ctx.path("dive-sites");
    const site = await importTemplateFromForm(ctx.db, ctx.shopId, ctx.form);
    if (!site) return land(back);
    return land(`${back}/${site.id}`, "imported");
  },
});
