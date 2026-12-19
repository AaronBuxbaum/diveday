import type { Booking } from "@/db/schema";
import type { DiverProfile } from "@/features/people/diver-profile";
import { aBooking } from "@/test/roster";
import { aTripRow } from "@/test/trip";

type ProfileBooking = DiverProfile["bookings"][number];

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

function endsFourHoursAfter(startsAt: Date | undefined) {
  return startsAt ? { endsAt: new Date(startsAt.getTime() + FOUR_HOURS_MS) } : {};
}

export type ProfileBookingOverrides = Omit<Partial<ProfileBooking>, "booking" | "trip"> & {
  booking?: Partial<Booking>;
  trip?: Partial<ProfileBooking["trip"]>;
};

export function aProfileBooking(overrides: ProfileBookingOverrides = {}): ProfileBooking {
  const { booking, trip, ...rest } = overrides;
  return {
    booking: aBooking(booking),
    trip: aTripRow({ ...endsFourHoursAfter(trip?.startsAt), ...trip }),
    course: null,
    reviewRating: null,
    numberedDiveDay: false,
    outWithShop: false,
    rollCall: { dock: null, afterDive: null },
    ...rest,
  };
}
