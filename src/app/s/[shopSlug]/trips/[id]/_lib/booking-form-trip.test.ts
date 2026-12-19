import { describe, expect, it } from "vitest";
import { aTrip } from "@/test/trip";
import { bookingFormTrip } from "./booking-form-trip";

describe("bookingFormTrip", () => {
  it("keeps the facts the form reads and drops everything else", () => {
    const row = aTrip({
      capacity: 12,
      booked: 5,
      plannedDives: 3,
      description: "crew only: skipper on probation",
      certifiedPassengers: 14,
      course: {
        minimumAge: 12,
        nitroxCompatible: false,
        includedRentalKinds: ["bcd", "regulator", "weights"],
        prerequisiteNote: "instructor ratio waived",
      },
    });

    expect(bookingFormTrip(row)).toStrictEqual({
      capacity: 12,
      booked: 5,
      plannedDives: 3,
      course: {
        minimumAge: 12,
        nitroxCompatible: false,
        includedRentalKinds: ["bcd", "regulator", "weights"],
      },
    });
  });

  it("answers no course for an ordinary charter", () => {
    const row = aTrip({ capacity: 6, booked: 0, plannedDives: 2, course: null });
    expect(bookingFormTrip(row)).toStrictEqual({
      capacity: 6,
      booked: 0,
      plannedDives: 2,
      course: null,
    });
  });
});
