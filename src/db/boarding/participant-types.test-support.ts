import { eq } from "drizzle-orm";
import { setBookingParticipantType } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { tripsWithDeleted } from "@/db/schema";
import type { ParticipantType } from "@/lib/bookings/participant-types";

export async function limits(
  db: AppDb,
  tripId: string,
  capacity: number,
  diverCapacity: number | null,
) {
  await db
    .update(tripsWithDeleted)
    .set({ capacity, diverCapacity })
    .where(eq(tripsWithDeleted.id, tripId));
}

/** The roster's "Coming as", from a staffer, on the departure in the URL. */
export async function change(
  db: AppDb,
  ids: { shopId: string; tripId: string; actorPersonId: string },
  bookingId: string,
  to: ParticipantType,
  confirmCertBlock = false,
) {
  return setBookingParticipantType(db, { ...ids, bookingId, to, confirmCertBlock });
}
