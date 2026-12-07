"use server";

import { z } from "zod";
import { draftRecapLine, hasSentTripRecap } from "@/features/after-the-dive/recap";
import { defineAnswer } from "@/features/platform/server-action";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * **recap**: "Draft it" on the recap highlight. Claude's line from the logged
 * sightings goes into the box for the crew to read, change and save; nothing
 * is written here, and a recap already sent takes no draft.
 */
export const draftRecapLineAction = defineAnswer({
  gate: "staff",
  bound: z.string(),
  takes: "args",
  input: z.tuple([z.custom<Record<string, string>>().optional()]),
  run: async ({ db, shopId }, _form, rawTripId): Promise<Record<string, string> | null> => {
    const tripId = uuidParam(rawTripId);
    if (!tripId) return null;
    if (await hasSentTripRecap(db, shopId, tripId)) return null;
    const line = await draftRecapLine(db, shopId, tripId, marineLifeNamesIn);
    return line ? { recapShoutout: line } : null;
  },
});
