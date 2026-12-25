import { eq } from "drizzle-orm";
import { refuseEncounteredDockSightings } from "@/db/demo/demo-sighting-guard";
import { clearCompletedDemoPhotoObligations } from "@/db/demo/private-photo-demo-guard";
import { isRehearsalTrip, shopRehearsalIds } from "@/db/demo/rehearsals";
import { boardingObservations, privatePersonPhotoUploads, tripsWithDeleted } from "@/db/schema";
import { call, refused, type Scene, scene } from "../scene";

export const DEMO_SCENES: readonly Scene[] = [
  scene(
    (db, a) =>
      db.insert(privatePersonPhotoUploads).values({
        url: "https://example.com/swept.jpg",
        shopId: a.shopId,
        personId: a.staffId,
        state: "retired",
        putFinished: true,
        cleanAfterPut: true,
      }),
    ({ shopId }) => [call(clearCompletedDemoPhotoObligations, shopId)],
  ),
  scene(
    (db, a) =>
      db
        .update(tripsWithDeleted)
        .set({ isRehearsal: true, isPrivate: true })
        .where(eq(tripsWithDeleted.id, a.tripId)),
    ({ shopId }, _arranged, a) => [
      call(isRehearsalTrip, shopId, a.tripId),
      call(shopRehearsalIds, shopId),
    ],
  ),
  scene(
    (db, a) =>
      db.insert(boardingObservations).values({
        shopId: a.shopId,
        tripId: a.tripId,
        bookingId: a.bookingId,
        clientKey: "swept-sighting",
        recordedByPersonId: a.staffId,
      }),
    ({ shopId }) => [
      refused("Demo cleanup blocked by dock sighting", refuseEncounteredDockSightings, shopId),
    ],
  ),
];
