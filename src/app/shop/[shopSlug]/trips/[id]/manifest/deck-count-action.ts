"use server";

import { z } from "zod";
import { parseDeckCount, recordDeckCount } from "@/features/boarding/deck-counts";
import { formValue } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import { manifestCheckpoint } from "./manifest-bound";

/** A deck count's answer: saved, a number the crew can fix, or "try again". */
export type DeckCountResult = { ok: true } | { ok: false; reason: "invalid" | "error" } | null;

/**
 * **The count on deck**: the heads the captain counted at this
 * checkpoint, crew included. Recorded and compared, never a gate: it closes,
 * opens and blocks nothing, and the per-person roll call stays the head count.
 * The write re-proves the staffer, the departure and the checkpoint.
 */
export const recordDeckCountAction = defineAnswer({
  gate: "staff",
  bound: manifestCheckpoint,
  takes: "state",
  input: z.object({ counted: formValue() }),
  failed: {
    action: "deck_count",
    severity: "safety",
    answer: (): DeckCountResult => ({ ok: false, reason: "error" }),
  },
  async run(ctx, input, { tripId, checkpoint }): Promise<DeckCountResult> {
    const counted = parseDeckCount(input.counted);
    if (counted === null) return { ok: false, reason: "invalid" };
    const outcome = await recordDeckCount(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      checkpoint,
      counted,
      recordedByPersonId: ctx.personId,
    });
    if (!outcome.ok) {
      return { ok: false, reason: outcome.reason === "count_invalid" ? "invalid" : "error" };
    }
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    return { ok: true };
  },
});
