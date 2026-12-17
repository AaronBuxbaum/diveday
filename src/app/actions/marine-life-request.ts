"use server";

import { z } from "zod";
import { getDiveSite } from "@/db/sites/dive-sites";
import { defineAnswer } from "@/features/platform/server-action";
import { recordMarineLifeRequest } from "@/features/sites/marine-life-requests";

/**
 * "Tell us what we are missing" — a shop asking DiveDay for a species the catalog does not carry.
 * The field guide is a selection from `MARINE_LIFE_CATALOG` and nothing else, so a shop diving
 * outside the tropical western Atlantic meets a picker that refuses its reef (ADR
 * 20260813-marine-life-is-diveday-copy).
 */
export const requestMarineLifeSpecies = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string(), z.string().nullable()]),
  invalid: () => undefined,
  run: async ({ session, db }, [query, diveSiteId]): Promise<void> => {
    // The site id arrives from the browser, so it is checked against this staffer's own shop before
    // it is stored.
    const site = diveSiteId ? await getDiveSite(db, session.user.shopId, diveSiteId) : null;
    await recordMarineLifeRequest(db, {
      shopId: session.user.shopId,
      requestedByPersonId: session.user.personId,
      query,
      diveSiteId: site?.id ?? null,
    });
  },
});
