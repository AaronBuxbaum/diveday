import { and, desc, eq, isNull, lt } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { tripConservation, trips } from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import { mustExist } from "@/lib/platform/must-exist";
import { DAY_MS, nowDate } from "@/lib/time/clock";

/**
 * What the crew picked up, cut or removed on past departures, so the shop's
 * conservation history reads as a season of work and not a single afternoon.
 * Each entry lands on its own returned departure, newest first.
 */
const HISTORY = [
  {
    kind: "litter_kg",
    quantity: 1.8,
    location: "Molasses Reef",
    note: "Discarded fishing gear and plastic collected by the crew.",
  },
  {
    kind: "lionfish_count",
    quantity: 7,
    location: "Benwood Wreck",
    note: "Crew recorded seven lionfish removed from the wreck.",
  },
  {
    kind: "line_m",
    quantity: 42,
    location: "French Reef",
    note: "Monofilament cut from the fire coral and sponges on the reef edge.",
  },
  {
    kind: "litter_items",
    quantity: 23,
    location: "Christ of the Abyss",
    note: "Cans, a tarp, and rope from the mooring field.",
  },
  {
    kind: "lionfish_count",
    quantity: 4,
    location: "Spiegel Grove",
    note: "Four lionfish from the bow and the deck rails.",
  },
  {
    kind: "lionfish_count",
    quantity: 6,
    location: "French Reef",
    note: "Six lionfish removed along the reef edge.",
  },
  {
    kind: "lionfish_count",
    quantity: 3,
    location: "Molasses Reef",
    note: "Three lionfish recorded on the afternoon cleanup.",
  },
  {
    kind: "litter_kg",
    quantity: 3.2,
    location: "Pickles Reef",
    note: "Lobster-trap debris and plastic sheeting lifted onto the boat.",
  },
] as const;

/** Recorded cleanups on returned departures; no readiness or boarding rows change. */
export async function seedConservation(db: DbExecutor, shopId: string, recorderId: string) {
  const existing =
    (await db.$count(
      tripConservation,
      and(eq(tripConservation.shopId, shopId), isNull(tripConservation.deletedAt)),
    )) > 0;
  if (existing) return;
  const past = await db
    .select({ id: trips.id, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        lt(trips.endsAt, new Date(nowDate().getTime() - DAY_MS)),
        notRehearsal(trips),
      ),
    )
    .orderBy(...unshownOrder(desc(trips.endsAt), desc(trips.id)))
    .limit(HISTORY.length);
  if (past.length === 0) return;
  await db.insert(tripConservation).values(
    past.map((trip, i) => ({
      shopId,
      tripId: trip.id,
      ...mustExist(HISTORY[i], "a cleanup for this departure"),
      recordedByPersonId: recorderId,
      recordedAt: trip.endsAt,
      updatedAt: trip.endsAt,
    })),
  );
}
