"use server";

import { z } from "zod";
import { setSeatSoldEmailChoice } from "@/features/bookings/seat-sold-alerts";
import { setHowItWentEmailChoice } from "@/features/day/how-it-went";
import { setAfterHoursPingChoice } from "@/features/messages/desk-pings";
import { type ActionContext, defineAnswer } from "@/features/platform/server-action";
import { setWeeklyDigestChoice } from "@/features/reports/weekly-digest";

type Choice = (
  db: ActionContext["db"],
  input: { shopId: string; personId: string; wanted: boolean },
) => Promise<unknown>;

/**
 * A staffer's own on-or-off answer to one email. Whose answer it is comes from
 * the session, never the call; anything but a real boolean is refused before it
 * reaches the row, since a server action's arguments arrive off the wire.
 */
function choice(save: Choice) {
  return defineAnswer({
    gate: "staff",
    takes: "args",
    input: z.tuple([z.boolean()]),
    invalid: () => undefined,
    run: async (ctx, [wanted]): Promise<void> => {
      await save(ctx.db, { shopId: ctx.shopId, personId: ctx.personId, wanted });
      ctx.revalidate(ctx.path("me", "email"));
    },
  });
}

/** The Monday email. */
export const setWeeklyDigestAction = choice(setWeeklyDigestChoice);

/** The after-hours desk ping. */
export const setAfterHoursPingAction = choice(setAfterHoursPingChoice);

/** The How it went email: a non-owner's answer is stored and never read, since only owners are sent it. */
export const setHowItWentEmailAction = choice(setHowItWentEmailChoice);

/** The seat-sold email, for owners and managers. */
export const setSeatSoldEmailAction = choice(setSeatSoldEmailChoice);
