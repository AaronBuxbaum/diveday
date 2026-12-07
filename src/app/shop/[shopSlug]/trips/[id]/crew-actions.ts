"use server";

/** Who crews a departure: day-of operating work, open to every staffer. */
import { z } from "zod";
import { withdrawCrewAwayAcknowledgement } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { getShopPersonName } from "@/db/people/people";
import { personClashesAfterMove } from "@/db/people/person-clashes";
import { recordTripActivity } from "@/db/platform/operations";
import { changeTripCrewOutcome, moveTripCrewMember } from "@/db/trips/trips";
import { defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { TRIP_CREW_ROLES } from "@/lib/crew-and-boats/crew-roles";
import { uuidParam } from "@/lib/platform/uuid";
import { tripBound } from "./trip-config";

/** The crew change a panel posts, read as `TripCrewChange` reads it. */
const crewChangeBound = z.object({
  tripId: z.string(),
  change: z.object({
    personId: z.string(),
    operation: z.enum(["assign", "unassign"]),
    tripRole: z.enum(TRIP_CREW_ROLES).nullable().optional(),
  }),
});

export const updateTripCrewAction = defineAnswer({
  gate: "staff",
  bound: crewChangeBound,
  run: async (
    ctx,
    _input,
    { tripId, change },
  ): Promise<{ ok: boolean; refusal?: "crew_clash" | "refused" }> => {
    const s = ctx.session;
    const db = ctx.db;
    // The outcome rather than the boolean, because the Crew panel has something
    // to say about one of the refusals: "you cannot put this person on two boats
    // at once" is a sentence a staffer can act on, and "that didn't save" is one
    // they can only tap again over.
    const outcome = await changeTripCrewOutcome(db, s.user.shopId, tripId, change, {
      actorPersonId: s.user.personId,
    });
    if (outcome.ok) {
      // One write path for crew (Today's board and the trip's CrewSection both
      // call this), so the trip's activity log — read from the Trip surface —
      // stays the single record of who touched the crew and when, regardless of
      // which surface they used.
      const crewName = await getShopPersonName(db, s.user.shopId, change.personId);
      if (crewName !== null) {
        await recordTripActivity(db, {
          shopId: s.user.shopId,
          tripId,
          actorPersonId: s.user.personId,
          subjectPersonId: change.personId,
          entry:
            change.operation === "assign"
              ? { code: "crew_assigned", crew: crewName }
              : { code: "crew_removed", crew: crewName },
        });
      }
      ctx.revalidate(ctx.path());
      ctx.revalidate(ctx.path("trips", tripId));
      ctx.revalidate(ctx.path("trips", tripId, "manifest"));
      return { ok: true };
    }
    return { ok: false, refusal: outcome.refusal };
  },
});

/**
 * **"No longer working it"**: takes back a
 * staffer's "working it anyway", so Today's row and the diver-side mark
 * return. Open to every staffer, like the crew itself; the write is scoped to
 * the session's shop and records who took it back.
 */
export const withdrawCrewAwayAcknowledgementAction = defineAction({
  gate: "staff",
  bound: z.object({ tripId: z.string(), personId: z.string() }),
  run: async (ctx, _input, { tripId, personId }) => {
    const page = ctx.path("trips", tripId);
    if (!uuidParam(tripId) || !uuidParam(personId)) return land(page);
    await withdrawCrewAwayAcknowledgement(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      personId,
      actorPersonId: ctx.personId,
    });
    return land(`${page}?view=edit#crew`, undefined, { also: [ctx.path()] });
  },
});

/**
 * **Move a crew member to another boat in one step**: off this
 * departure and onto the other, keeping their job aboard, or neither
 * (`moveTripCrewMember`). Two crews on one person at once is refused there; a
 * seat they hold on an overlapping boat is a warning, read after the move
 * commits so whichever write landed last is the one that says it.
 */
export const moveTripCrewAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const s = ctx.session;
    const page = ctx.path("trips", tripId);
    const back = `${page}?view=edit#crew`;
    const personId = ctx.form.get("personId");
    const toTripId = ctx.form.get("toTripId");
    if (
      !uuidParam(tripId) ||
      typeof personId !== "string" ||
      !uuidParam(personId) ||
      typeof toTripId !== "string" ||
      !uuidParam(toTripId)
    ) {
      return land(back);
    }
    const db = ctx.db;
    const shopId = s.user.shopId;
    const moved = await moveTripCrewMember(
      db,
      shopId,
      { personId, fromTripId: tripId, toTripId },
      { actorPersonId: s.user.personId },
    );
    if (!moved.ok) {
      return land(back, "crew-conflict");
    }
    const crewName = await getShopPersonName(db, shopId, personId);
    if (crewName !== null) {
      for (const [trip, code] of [
        [tripId, "crew_removed"],
        [toTripId, "crew_assigned"],
      ] as const) {
        await recordTripActivity(db, {
          shopId,
          tripId: trip,
          actorPersonId: s.user.personId,
          subjectPersonId: personId,
          entry: { code, crew: crewName },
        });
      }
    }
    const clashes = await personClashesAfterMove(db, shopId, toTripId, personId);
    ctx.revalidate(ctx.path());
    ctx.revalidate(ctx.path("schedule", "board"));
    ctx.revalidate(ctx.path("trips", toTripId));
    ctx.revalidate(ctx.path("trips", toTripId, "manifest"));
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    return land(back, clashes.length > 0 ? "crew-moved-clash" : "crew-moved");
  },
});
