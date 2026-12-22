"use server";

import { headers } from "next/headers";
import { getAuth } from "@/db/accounts/auth";
import { definePublicAction } from "@/features/platform/public-action";
import { go } from "@/features/platform/token-action";

export const signOutAction = definePublicAction({
  limits: "nothing-to-guard",
  run: async () => {
    const auth = await getAuth();
    await auth.api.signOut({ headers: await headers() });
    return go("/");
  },
});
