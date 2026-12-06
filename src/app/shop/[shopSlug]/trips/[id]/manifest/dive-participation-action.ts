"use server";

import { z } from "zod";
import { recordDiveParticipation } from "@/features/after-the-dive/dive-participation";
import { single } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import { DIVE_PARTICIPATIONS } from "@/lib/after-the-dive/dive-participation";
import { rollCallCheckpointOrdinal } from "@/lib/boarding/roll-call";
import { manifestCheckpoint } from "./manifest-bound";

/**
 * One seat's note on the dive this checkpoint follows: dived,
 * sat out, or unknown again. Writes nothing to the roll call and moves no
 * count; the write re-proves the staffer, the departure, the dive and the seat
 * against the session's shop. No redirect: the sheet settles in place.
 */
export const recordDiveParticipationAction = defineAnswer({
  gate: "staff",
  bound: manifestCheckpoint,
  input: z.object({
    bookingId: single(z.string().uuid()),
    participation: single(z.enum(DIVE_PARTICIPATIONS)),
  }),
  invalid: () => ({ ok: false }),
  async run(ctx, input, { tripId, checkpoint }): Promise<{ ok: boolean }> {
    if (checkpoint === "departure") return { ok: false };
    try {
      const outcome = await recordDiveParticipation(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        bookingId: input.bookingId,
        diveNumber: rollCallCheckpointOrdinal(checkpoint),
        participation: input.participation,
        recordedByPersonId: ctx.personId,
      });
      if (!outcome.ok) return { ok: false };
    } catch {
      return { ok: false };
    }
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    return { ok: true };
  },
});
