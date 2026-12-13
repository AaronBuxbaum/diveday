import type { DbExecutor } from "@/db/client";
import { type DepartureBoatSafety, departureBoatSafetyFor } from "@/db/safety/boat-safety";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { manifestPhysicalCounts } from "@/lib/boarding/manifests";
import { departureCrewCount } from "@/lib/safety/boat-safety";

export function departureBoatSafetyOfManifest(
  db: DbExecutor,
  shopId: string,
  departure: TripManifest,
  input: { boatId?: string | null; timeZone: string; now: Date },
): Promise<DepartureBoatSafety | null> {
  return departureBoatSafetyFor(db, shopId, {
    tripId: departure.trip.id,
    boatId: input.boatId,
    startsAt: departure.trip.startsAt,
    timeZone: input.timeZone,
    now: input.now,
    passengers: { booked: departure.summary.totalDivers, boarded: departure.summary.boarded },
    persons: manifestPhysicalCounts(departure),
    crew: departureCrewCount(departure.crew),
  });
}
