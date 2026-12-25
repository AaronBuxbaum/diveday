import type { CourseFormsForBooking } from "@/db/training/course-forms-enrollment";
import { nowDate } from "@/lib/time/clock";

export function aCourseFormsReading(
  shopId: string,
  bookingId: string,
  owed: boolean,
): CourseFormsForBooking {
  const form = {
    shopId,
    formId: "form-1",
    versionId: "version-1",
    version: 1,
    title: "Liability release",
    position: 0,
  };
  return {
    enrollment: {
      bookingId,
      personId: "person-1",
      fullName: "Sam Student",
      dateOfBirth: null,
      minorDeclared: false,
      identityHeld: false,
      viaBookingId: null,
      tripId: "trip-1",
      tripTitle: "Open Water",
      startsAt: nowDate(),
      endsAt: nowDate(),
      timezone: "UTC",
      context: { shopName: "Reef Divers", courseTitle: "Open Water", instructorNames: "" },
    },
    required: [form],
    outstanding: owed ? [{ ...form, body: "", gap: "unsigned" }] : [],
  };
}
