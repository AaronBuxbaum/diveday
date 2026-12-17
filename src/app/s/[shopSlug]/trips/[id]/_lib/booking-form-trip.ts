import type { RentableItemKind } from "@/lib/gear/rentals";
import type { Trip } from "../_components/types";

/**
 * **The departure as the booking form sees it**: the facts the client component reads (its seats,
 * its dives, and its course's age and gas rules, and which rental kinds its fee includes), and
 * nothing else.
 */
export type BookingFormTrip = {
  capacity: number;
  booked: number;
  plannedDives: number;
  course: {
    minimumAge: number | null;
    nitroxCompatible: boolean;
    includedRentalKinds: RentableItemKind[];
  } | null;
};

export function bookingFormTrip(
  trip: Pick<Trip, "capacity" | "booked" | "plannedDives" | "course">,
): BookingFormTrip {
  return {
    capacity: trip.capacity,
    booked: trip.booked,
    plannedDives: trip.plannedDives,
    course: trip.course
      ? {
          minimumAge: trip.course.minimumAge,
          nitroxCompatible: trip.course.nitroxCompatible,
          includedRentalKinds: trip.course.includedRentalKinds,
        }
      : null,
  };
}
