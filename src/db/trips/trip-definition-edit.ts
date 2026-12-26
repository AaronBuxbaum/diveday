import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { captureDepartureBoatSafety, departureBoatSafetySnapshot } from "@/db/safety/boat-safety";
import type { Trip } from "@/db/schema";
import { boats, tripsWithDeleted } from "@/db/schema";
import { hasSailed } from "@/lib/trips/trips";
import type { TripPatch, UpdateTripOutcome } from "./trips-record";

/** An integer column's new value, or null on a rehearsal (ADR 20261012-rehearsal-departures). */
function unlessRehearsal(value: number | null) {
  return sql`case when ${tripsWithDeleted.isRehearsal} then null else ${value}::integer end`;
}

export function tripColumnsOf(patch: TripPatch, onACourse: boolean) {
  return {
    title: patch.title,
    description: patch.description ?? null,
    meetingPointLabel: patch.meetingPointLabel ?? null,
    meetingPointAddress: patch.meetingPointAddress ?? null,
    ...(patch.arrivalLandmark === undefined ? {} : { arrivalLandmark: patch.arrivalLandmark }),
    ...(patch.arrivalParkingNote === undefined
      ? {}
      : { arrivalParkingNote: patch.arrivalParkingNote }),
    ...(patch.arrivalTransitNote === undefined
      ? {}
      : { arrivalTransitNote: patch.arrivalTransitNote }),
    ...(patch.arrivalLookFor === undefined ? {} : { arrivalLookFor: patch.arrivalLookFor }),
    ...(patch.arrivalFirstInteraction === undefined
      ? {}
      : { arrivalFirstInteraction: patch.arrivalFirstInteraction }),
    ...(patch.arrivalPhotoUrl === undefined ? {} : { arrivalPhotoUrl: patch.arrivalPhotoUrl }),
    startsAt: patch.startsAt,
    endsAt: patch.endsAt,
    capacity: patch.capacity,
    // **A rehearsal keeps no price, deposit or minimum** (ADR
    // 20261012-rehearsal-departures), whatever the details form posts: the
    // same coercion `insertTripInstance` applies at creation, held here in
    // SQL against the row's own flag so no edit can make one chargeable.
    priceCents: unlessRehearsal(patch.priceCents ?? null),
    depositCents: unlessRehearsal(patch.depositCents ?? null),
    cancellationWindowHours: unlessRehearsal(patch.cancellationWindowHours ?? null),
    minimumBookings: unlessRehearsal(patch.minimumBookings ?? null),
    minimumDecisionHours: unlessRehearsal(
      patch.minimumBookings ? (patch.minimumDecisionHours ?? null) : null,
    ),
    // Each omitted rather than defaulted: a caller that did not send the
    // field is not asking for a change.
    ...(patch.diveMode === undefined ? {} : { diveMode: patch.diveMode }),
    ...(patch.boatId === undefined ? {} : { boatId: patch.boatId }),
    ...(patch.lensId === undefined ? {} : { lensId: patch.lensId }),
    // A rehearsal stays private (`trips_rehearsal_is_private`): unticking
    // Private on one is a no-op rather than a constraint error.
    ...(patch.isPrivate === undefined
      ? {}
      : {
          isPrivate: sql`(${tripsWithDeleted.isRehearsal} or ${patch.isPrivate})`,
        }),
    ...(patch.selfGuided === undefined ? {} : { selfGuided: onACourse ? false : patch.selfGuided }),
    ...(patch.exceedsNoDecoLimits === undefined
      ? {}
      : { exceedsNoDecoLimits: patch.exceedsNoDecoLimits }),
    ...(patch.lunchAboard === undefined ? {} : { lunchAboard: patch.lunchAboard }),
    ...(patch.wetsuitThicknessMm === undefined
      ? {}
      : { wetsuitThicknessMm: patch.wetsuitThicknessMm }),
  };
}

export async function hullRefusal(
  tx: DbExecutor,
  shopId: string,
  existing: Pick<Trip, "boatId" | "diveMode" | "startsAt">,
  patch: TripPatch,
): Promise<UpdateTripOutcome | null> {
  const nextMode = patch.diveMode ?? existing.diveMode;
  const nextBoatId = patch.boatId === undefined ? existing.boatId : patch.boatId;
  if (nextMode === "boat" && nextBoatId) {
    const [hull] = await tx
      .select({ certifiedPassengers: boats.certifiedPassengers })
      .from(boats)
      .where(and(eq(boats.shopId, shopId), eq(boats.id, nextBoatId), isNull(boats.deletedAt)))
      .limit(1)
      .for("share");
    if (!hull) return { ok: false, reason: "boat_not_found" };
    if (hull.certifiedPassengers !== null && patch.capacity > hull.certifiedPassengers) {
      return {
        ok: false,
        reason: "capacity_above_certificate",
        detail: { limit: hull.certifiedPassengers },
      };
    }
  }
  return null;
}

// The existing snapshot is mutable until sailing. Keep the replacement
// hull under the same trip lock as the swap, without deleting evidence.
// Clearing the boat retains its named record; the log labels the mismatch.
export async function recordBoatSwap(
  tx: DbExecutor,
  {
    shopId,
    tripId,
    before,
    toBoatId,
    toBoatName,
    actorPersonId,
    changedAt,
  }: {
    shopId: string;
    tripId: string;
    before: Pick<Trip, "boatId" | "diveMode" | "startsAt">;
    toBoatId: string | null;
    toBoatName: string | null;
    actorPersonId: TripPatch["changeActorPersonId"];
    changedAt: Date;
  },
) {
  const kept = await departureBoatSafetySnapshot(tx, shopId, tripId);
  let snapshot: "refreshed" | "kept" | "none" = kept ? "kept" : "none";
  if (kept && toBoatId !== null && !hasSailed(before.startsAt, changedAt)) {
    const captured = await captureDepartureBoatSafety(tx, shopId, tripId, changedAt);
    if (captured === "captured") snapshot = "refreshed";
  }
  if (actorPersonId) {
    // Historical identity, including a hull the center has since deleted.
    const [previousBoat] = before.boatId
      ? await tx
          .select({ name: boats.name })
          .from(boats)
          .where(and(eq(boats.shopId, shopId), eq(boats.id, before.boatId)))
          .limit(1)
      : [];
    await recordShopActivity(tx, {
      shopId,
      actorPersonId: actorPersonId,
      write: {
        code: "departure_boat_changed",
        tripId,
        fromBoat: previousBoat?.name ?? null,
        toBoat: toBoatName,
        snapshot,
      },
    });
  }
}
