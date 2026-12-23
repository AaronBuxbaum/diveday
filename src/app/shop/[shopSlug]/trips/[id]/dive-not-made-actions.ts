"use server";

/**
 * **"Dive N not made", and its undo**, from Wrapped up. The safety contract lives in
 * `recordDiveNotMade` (`src/db/trips/dive-not-made.ts`), which re-checks every condition under the
 * trip's lock; the shop and the person come off the session, never the form.
 */
import {
  type DiveNotMadeOutcome,
  recordDiveNotMade,
  undoDiveNotMade,
} from "@/db/trips/dive-not-made";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { tripBound } from "./trip-config";

export const recordDiveNotMadeAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: (ctx, _input, tripId) => act(ctx, tripId, "record"),
});

export const undoDiveNotMadeAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: (ctx, _input, tripId) => act(ctx, tripId, "undo"),
});

async function act(ctx: ActionContext, tripId: string, which: "record" | "undo") {
  const session = ctx.session;
  const back = `${ctx.path("trips", tripId)}?phase=wrapped`;
  const dive = Number(ctx.form.get("dive"));
  if (!uuidParam(tripId) || !Number.isInteger(dive)) return land(back, "dive-not-made-stale");
  const input = {
    shopId: session.user.shopId,
    tripId,
    diveNumber: dive,
    personId: session.user.personId,
  };
  const db = ctx.db;
  const outcome =
    which === "record" ? await recordDiveNotMade(db, input) : await undoDiveNotMade(db, input);
  return land(back, noticeFor(outcome, which), { also: [ctx.path("trips", tripId, "manifest")] });
}

function noticeFor(outcome: DiveNotMadeOutcome, which: "record" | "undo") {
  if (outcome.ok) return which === "record" ? "dive-not-made" : "dive-not-made-undone";
  switch (outcome.reason) {
    case "not_crew":
      return "dive-not-made-not-crew";
    case "dive_counted":
      return "dive-not-made-counted";
    case "dive_logged":
      return "dive-not-made-logged";
    case "boat_not_left":
      return "dive-not-made-not-left";
    case "already_not_made":
    case "dive_not_planned":
    case "not_recorded":
    case "trip_unavailable":
      // Already said, already undone, a dive the plan no longer holds, a
      // departure no longer there: the page as it stands now says which.
      return "dive-not-made-stale";
  }
}
