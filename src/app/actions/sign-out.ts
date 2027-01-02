"use server";

import { cookies, headers } from "next/headers";
import { getAuth } from "@/db/accounts/auth";
import { definePublicAction } from "@/features/platform/public-action";
import { go } from "@/features/platform/token-action";
import { SHOP_DOOR_COOKIE } from "@/lib/accounts/shop-door-cookie";

export const signOutAction = definePublicAction({
  limits: "nothing-to-guard",
  run: async () => {
    const auth = await getAuth();
    await auth.api.signOut({ headers: await headers() });
    (await cookies()).delete(SHOP_DOOR_COOKIE);
    return go("/");
  },
});
