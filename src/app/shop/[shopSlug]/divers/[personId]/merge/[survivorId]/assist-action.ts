"use server";

import { z } from "zod";
import { canPersonMergeDiver } from "@/db/accounts/authz";
import { runAssist } from "@/features/ai/assists";
import { readUnsurePair } from "@/features/ai/desk-assists";
import { SAME_PERSON_FEATURE, samePersonCall, samePersonRead } from "@/features/people/same-person";
import { defineAnswer } from "@/features/platform/server-action";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";

/**
 * **dupes**: Claude's read of a pair the duplicate check matched on the name
 * alone. It is a sentence beside the merge, never the merge: the staffer
 * still decides, and nothing is written. Only the minimised pair goes out
 * (`samePersonCall`); medical and waiver answers are not read at all.
 */
export const readSamePersonAction = defineAnswer({
  gate: ({ sourceId }) => [
    {
      allow: canPersonMergeDiver,
      refusal: { notice: "not-authorized-merge", landing: ["divers", sourceId] },
    },
  ],
  bound: z.object({ sourceId: z.uuid(), survivorId: z.uuid() }),
  run: async (
    ctx,
    _input,
    { sourceId, survivorId },
  ): Promise<{ heading: string; lines: string[] } | null> => {
    const { db } = ctx;
    const shop = await ctx.shop();
    const pair = await readUnsurePair(db, shop.id, sourceId, survivorId);
    if (!pair) return null;
    const locale = await requestLocale(shop.defaultLocale);
    const value = await runAssist(db, {
      shopId: shop.id,
      feature: SAME_PERSON_FEATURE,
      call: samePersonCall(pair[0], pair[1], locale),
    });
    const read = samePersonRead(value);
    if (!read) return null;
    const t = staffTranslator(locale);
    return { heading: t(`deskAssists.dupes.verdict.${read.verdict}`), lines: read.reasons };
  },
});
