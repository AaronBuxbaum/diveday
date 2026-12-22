"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { definePublicAnswer } from "@/features/platform/public-action";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/i18n/locale-cookie";
import { isDiverLocale } from "@/i18n/settings";
import { runtimeMode } from "@/lib/platform/runtime-mode";

/**
 * Remember the language this reader picked. Nothing here is authorization-sensitive — the worst a
 * forged call achieves is rendering the app in Spanish — but there is no reason to build the weaker
 * version.
 */
export const setLocaleAction = definePublicAnswer({
  takes: "args",
  input: z.tuple([z.string().refine(isDiverLocale)]),
  invalid: () => {},
  limits: "nothing-to-guard",
  run: async ([locale]): Promise<void> => {
    (await cookies()).set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: LOCALE_COOKIE_MAX_AGE,
      sameSite: "lax",
      // Nothing in the browser reads this — the words are chosen during the
      // server render — so it has no business being script-readable.
      httpOnly: true,
      secure: runtimeMode().secureCookies,
    });
    // Every rendered page holds words in the old language, and the words are
    // chosen on the server, so nothing short of the whole tree is stale.
    revalidatePath("/", "layout");
  },
});
