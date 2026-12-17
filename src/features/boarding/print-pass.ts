import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { boats, bookings, people, trips } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";

/**
 * One booking as a paper pass prints it (ADR 20260908-one-hand): who, which departure, which hull, where.
 * Never readiness, waivers, medical answers or money: a sheet left on a boat seat. Live trips only, via
 * the `trips` view.
 */
export type PassBooking = {
  bookingId: string;
  diverName: string;
  /** The diver's first-hand language, or null: the pass prints in it. */
  diverLocale: string | null;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  boatName: string | null;
  meetingPointLabel: string | null;
  meetingPointAddress: string | null;
  arrivalLandmark: string | null;
  arrivalParkingNote: string | null;
  courseSession: boolean;
};

export async function getPassBooking(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<PassBooking | null> {
  const [row] = await db
    .select({
      bookingId: bookings.id,
      diverName: people.fullName,
      diverLocale: people.locale,
      tripId: trips.id,
      tripTitle: trips.title,
      startsAt: trips.startsAt,
      boatName: boats.name,
      meetingPointLabel: trips.meetingPointLabel,
      meetingPointAddress: trips.meetingPointAddress,
      arrivalLandmark: trips.arrivalLandmark,
      arrivalParkingNote: trips.arrivalParkingNote,
      courseId: trips.courseId,
    })
    .from(bookings)
    // The name on the paper is this shop's record.
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, shopId)))
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .leftJoin(boats, eq(boats.id, trips.boatId))
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        // A cancelled seat is not a pass.
        seatNotCancelled,
      ),
    );
  if (!row) return null;
  const { courseId, ...pass } = row;
  return { ...pass, courseSession: courseId !== null };
}
