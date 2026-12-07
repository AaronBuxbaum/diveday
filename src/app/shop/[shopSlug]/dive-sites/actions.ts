"use server";

import { revalidateAndRedirect } from "@/features/platform/navigation";
import { defineAction, land } from "@/features/platform/server-action";
import { shopPath } from "@/lib/platform/staff-notices";
import { importTemplateFromForm } from "./site-forms";
import { requireSiteEditor } from "./site-gate";

/**
 * Copy a DiveDay catalog template into the session's own shop and open the new
 * site. A form that names no template in the catalog lands back on the library
 * with nothing written. It lives here, not inline in `page.tsx`, to be testable; the way back
 * comes from the
 * session, never from the page's URL.
 */
export const importDiveSiteTemplateAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const active = ctx.session;
    await requireSiteEditor(active);
    const back = shopPath(active.user.shopSlug, "dive-sites");
    const site = await importTemplateFromForm(ctx.db, active.user.shopId, ctx.form);
    if (!site) revalidateAndRedirect(back);
    return land(`${back}/${site.id}`, "imported");
  },
});
