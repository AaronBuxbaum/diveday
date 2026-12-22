"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { signOutDiver } from "@/features/accounts/diver-sign-in";
import { defineTokenAction, go, publicDoor } from "@/features/platform/token-action";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

/** Sign out of one shop's pages and land on its schedule (ADR 20261125-diver-sign-in). */
export const signOutDiverAction = defineTokenAction({
  door: publicDoor(z.string(), { limits: "nothing-to-guard" }),
  run: async (shopSlug) => {
    await signOutDiver(await getDb(), shopSlug);
    return go(publicSchedulePath(shopSlug));
  },
});
