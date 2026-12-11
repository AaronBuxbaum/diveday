"use server";

import { z } from "zod";
import { canPersonAddDiver } from "@/db/accounts/authz";
import { createDiver, findLiveDiverIdByEmail } from "@/features/people/divers";
import { defineAction, land } from "@/features/platform/server-action";
import { diverSearchPrefill } from "@/lib/people/person-fields";

/** What the staffer typed into the search: a name, an email or a phone. */
const searchForm = z.object({ query: z.string().default("") });

/** Create the person behind a staff search and land directly on their record. */
export const createDiverFromSearchAction = defineAction({
  gate: [
    {
      allow: canPersonAddDiver,
      refusal: { notice: "not-authorized", landing: ["divers"] },
    },
  ],
  input: searchForm,
  invalid: (ctx) => land(ctx.path("divers"), "invalid"),
  run: async (ctx, { query: typed }) => {
    const roster = ctx.path("divers");
    const query = typed.trim();
    const prefill = diverSearchPrefill(query);
    if (!query || Object.keys(prefill).length === 0) return land(roster, "invalid");

    const person = await createDiver(ctx.db, {
      shopId: ctx.shopId,
      fullName: prefill.name,
      email: prefill.email,
      phone: prefill.phone,
    });
    let personId = person?.id;

    // Choosing "Add diver" for an email that appeared in the search results is
    // still safe: the email is the identity key, so take the staffer to the
    // existing record instead of making a duplicate.
    if (!person && prefill.email) {
      personId = (await findLiveDiverIdByEmail(ctx.db, ctx.shopId, prefill.email)) ?? undefined;
    }

    if (!personId) return land(roster, "invalid");
    return land(`${ctx.path("divers", personId)}?edit=1`, undefined, { also: [roster] });
  },
});
