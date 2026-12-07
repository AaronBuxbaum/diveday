"use server";

import { z } from "zod";
import { dismissBoardingObservation } from "@/db/boarding/boarding-observations";
import { settleDockObservations } from "@/features/boarding/no-show";
import { type ActionContext, defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { tripBound } from "../trip-config";

/** The departure and the board, which both show who is waiting at the dock. */
function refreshDock(ctx: ActionContext, tripId: string) {
  ctx.revalidate(ctx.path("trips", tripId));
  ctx.revalidate(ctx.path("schedule", "board"));
}

/**
 * "Try again" on a diver waiting at the dock: the departure's
 * observations are allocated again under its lock, so a seat freed since, or
 * an instructor added since, puts them back. Open to every staffer, as the
 * desk's own tap is; scoped to the session's shop.
 */
export const retryDockObservationsAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    if (!uuidParam(tripId)) return;
    // A staffer asked: the one pass that may still seat a diver after the boat's start.
    await settleDockObservations(ctx.db, { shopId: ctx.shopId, tripId, by: "desk" });
    refreshDock(ctx, tripId);
  },
});

/** "Dismiss": the observation no longer stands; recorded with who said so. */
export const dismissDockObservationAction = defineAnswer({
  gate: "staff",
  bound: z.object({ tripId: z.string(), observationId: z.string() }),
  run: async (ctx, _input, { tripId, observationId }) => {
    if (!uuidParam(tripId) || !uuidParam(observationId)) return;
    await dismissBoardingObservation(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      observationId,
      actorPersonId: ctx.personId,
    });
    refreshDock(ctx, tripId);
  },
});
