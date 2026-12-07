"use server";

import { z } from "zod";
import { acknowledgeFlySafeFollowUp } from "@/db/safety/fly-safe-correction";
import { defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * Staff attest to resolving the advice; this is not an email delivery receipt.
 * The follow-up's own trip is revalidated too, since its Wrapped up lists it as
 * left to close out.
 */
export const acknowledgeFlySafeAction = defineAnswer({
  gate: "staff",
  bound: z.object({ tripId: z.string(), bookingId: z.string(), fingerprint: z.string() }),
  run: async (ctx, _input, { tripId, bookingId, fingerprint }): Promise<void> => {
    if (!uuidParam(tripId) || !uuidParam(bookingId) || !/^[a-f0-9]{64}$/.test(fingerprint)) return;
    await acknowledgeFlySafeFollowUp(ctx.db, {
      shopId: ctx.shopId,
      bookingId,
      fingerprint,
      actorPersonId: ctx.personId,
    });
    ctx.revalidate(ctx.path());
    ctx.revalidate(ctx.path("trips", tripId));
  },
});
