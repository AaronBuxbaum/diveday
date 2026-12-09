"use server";

import { z } from "zod";
import { canPersonManageShopSettings } from "@/db/accounts/authz";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import {
  acceptSetupLine,
  dismissSetupLine,
  readWebsiteForSetup,
} from "@/features/shop-setup/website-setup";

const siteForm = z.object({ site: z.string().max(500).default("") });
const lineForm = z.object({ key: z.string().max(64).default("") });

/**
 * **Set up from the website** (ADR 20261018-claude-assists; the `setup`
 * assist). Reading a site stores proposals and writes nothing to the shop;
 * each accepted line is one narrow write, the owner's own tap. Gated like the
 * settings these lines land in, and re-checked on every post.
 */
const gate = [
  {
    allow: canPersonManageShopSettings,
    refusal: { notice: "settings-not-authorized" },
  },
] as const;

const tabOf = (ctx: ActionContext) => `${ctx.path("settings", "import")}?what=website`;

export const readWebsiteSetupAction = defineAction({
  gate,
  input: siteForm,
  run: async (ctx, { site }) => {
    const outcome = await readWebsiteForSetup(ctx.db, { shopId: ctx.shopId, site });
    return land(tabOf(ctx), `setup-${outcome}` as const);
  },
});

export const acceptSetupLineAction = defineAction({
  gate,
  input: lineForm,
  run: async (ctx, { key }) => {
    const outcome = await acceptSetupLine(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      key,
    });
    // The board's own Add a departure, opened on the draft this line became.
    if (outcome === "departure-drafted") return land(`${ctx.path("schedule", "board")}?add=1`);
    return land(tabOf(ctx), outcome === "saved" ? "setup-saved" : "setup-gone");
  },
});

export const dismissSetupLineAction = defineAction({
  gate,
  input: lineForm,
  run: async (ctx, { key }) => {
    const dismissed = await dismissSetupLine(ctx.db, ctx.shopId, key);
    return dismissed ? land(tabOf(ctx)) : land(tabOf(ctx), "setup-gone");
  },
});
