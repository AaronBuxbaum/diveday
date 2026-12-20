import { and, eq, inArray } from "drizzle-orm";
import { cancelBooking, createBooking, restoreBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { boardingObservations, bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { markBookingNoShow, undoBookingNoShow } from "@/features/boarding/no-show";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";

export async function departedTwoSeatBoat(db: AppDb, shopId: string) {
  const trip = await createTrip(db, {
    shopId,
    title: "Two seats, ten minutes past the start",
    startsAt: new Date(nowMs() + 48 * 60 * MINUTE_MS),
    endsAt: new Date(nowMs() + 52 * 60 * MINUTE_MS),
    capacity: 2,
  });
  if (!trip) throw new Error("departure not created");
  const startsAt = new Date(nowMs() - 10 * MINUTE_MS);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt, endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE_MS) })
    .where(eq(tripsWithDeleted.id, trip.id));
  const [staff] = await listStaff(db, shopId);
  if (!staff) throw new Error("the seeded shop has no staff");
  const staffId = staff.person.id;

  const book = async (fullName: string) => {
    const outcome = await createBooking(db, { actor: "staff", shopId, tripId: trip.id, fullName });
    if (!outcome.ok) throw new Error(`${fullName} was not seated: ${outcome.reason}`);
    return outcome.bookingId;
  };
  const asStaff = (bookingId: string) => ({ shopId, bookingId, recordedByPersonId: staffId });
  const openSightings = (bookingIds: string[]) =>
    db
      .select({
        bookingId: boardingObservations.bookingId,
        code: boardingObservations.conflictCode,
      })
      .from(boardingObservations)
      .where(
        and(
          inArray(boardingObservations.bookingId, bookingIds),
          inArray(boardingObservations.state, ["pending", "conflict"]),
        ),
      );
  const statusOf = async (bookingId: string) => {
    const [row] = await db
      .select({ status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    return row?.status;
  };

  const leaveSightingOpenOnBookedSeat = (bookingId: string) =>
    db
      .update(boardingObservations)
      .set({ state: "conflict", conflictCode: "trip_full" })
      .where(eq(boardingObservations.bookingId, bookingId));

  async function heldAgainUnderAnOldSighting() {
    const early = await book("Early Diver");
    const second = await book("Second Diver");
    await markBookingNoShow(db, asStaff(early));
    const walkUp = await book("Walk-up Diver");
    await undoBookingNoShow(db, asStaff(early));
    await cancelBooking(db, shopId, early);
    await cancelBooking(db, shopId, walkUp);
    if ((await restoreBooking(db, shopId, early)) !== "restored") {
      throw new Error("the early diver was not put back");
    }
    await leaveSightingOpenOnBookedSeat(early);
    return { early, second, walkUp };
  }

  async function waitingBehindAFullBoat() {
    const first = await book("Seated Diver");
    const late = await book("Late Diver");
    await markBookingNoShow(db, asStaff(late));
    const walkUp = await book("Walk-up Diver");
    await undoBookingNoShow(db, asStaff(late));
    return { first, late, walkUp };
  }

  return {
    tripId: trip.id,
    staffId,
    asStaff,
    openSightings,
    statusOf,
    heldAgainUnderAnOldSighting,
    waitingBehindAFullBoat,
  };
}
