import { and, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, trips } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { issueCourseCode, recordCourseCodes } from "./course-codes";

const BOOKING = "course_elearning_codes_booking_unique";
const TEXT = "course_elearning_codes_code_unique";

describe("issueCourseCode and the indexes on codes", () => {
  it("passes over a code only for the seat's own index", async () => {
    const { db, shop } = await seededShopContext();
    const [seat] = await db
      .select({ bookingId: bookings.id, courseId: trips.courseId })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(and(isNotNull(trips.courseId), eq(bookings.shopId, shop.id)))
      .limit(1);
    const [staff] = await listStaff(db, shop.id);
    if (!seat?.courseId || !staff) throw new Error("seeded course session is missing");
    await recordCourseCodes(db, { shopId: shop.id, courseId: seat.courseId, codes: ["AAA-1"] });
    const issue = () =>
      issueCourseCode(db, {
        shopId: shop.id,
        bookingId: seat.bookingId,
        staffPersonId: staff.person.id,
      });
    await expect(
      whileViolating(db, "course_elearning_codes", TEXT, issue),
    ).rejects.toMatchObject(thrownViolation(TEXT));
    expect(await whileViolating(db, "course_elearning_codes", BOOKING, issue)).toEqual({
      ok: false,
      reason: "none_left",
    });
  });
});
