import { and, eq, gt, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { bookings, courseFormRecords, courses, tripsWithDeleted } from "@/db/schema";
import { listCourseForms } from "@/db/training/course-forms";
import { courseFormsAwaitingTextByCourse } from "@/db/training/course-forms-requirements";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { courseFormAwaitingText } from "@/lib/training/course-forms";
import { seededShopContext } from "@/test/db";
import { DEMO_SHOP_TIMEZONE } from "./clock";
import { guardianNameFor } from "./course-form-wording";

/**
 * **The demo's course forms are worded and signed**:
 * no "Needs your text", no "courses need their agency form wording", and no
 * seeded student left owing a form the seed just put words into.
 */
describe("guardianNameFor", () => {
  it("invents a parent sharing the student's surname", () => {
    expect(guardianNameFor("Mia Torres")).toBe("Alex Torres");
  });

  it("never gives a student called Alex a co-signer with their own name", () => {
    expect(guardianNameFor("Alex Torres")).toBe("Sam Torres");
  });
});

describe("the seeded course forms", () => {
  it("carry the shop's words, so no course is waiting on them", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const forms = await listCourseForms(db, shop.id);
    expect(forms.length).toBeGreaterThan(0);
    expect(forms.filter((form) => courseFormAwaitingText(form.body))).toEqual([]);
    const courseIds = (
      await db.select({ id: courses.id }).from(courses).where(eq(courses.shopId, shop.id))
    ).map((course) => course.id);
    expect((await courseFormsAwaitingTextByCourse(db, shop.id, courseIds)).size).toBe(0);
  });

  it("leave no booked student owing one", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const sessions = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          isNotNull(tripsWithDeleted.courseId),
          eq(tripsWithDeleted.status, "scheduled"),
          gt(tripsWithDeleted.startsAt, nowDate()),
        ),
      );
    expect(sessions.length).toBeGreaterThan(0);
    let students = 0;
    for (const session of sessions) {
      const rows = await listTripReadiness(db, shop.id, session.id);
      for (const row of rows) {
        students += 1;
        expect(row.owedCourseForms).toEqual([]);
      }
    }
    expect(students).toBeGreaterThan(0);
  });

  it("were signed one by one at the desk, not all in the same second", async () => {
    // Layer r4-6 review: one `signedAt` for every student is the "a hundred
    // people signed in the same second" shape the waiver evidence seed exists
    // to remove.
    const { db, shop } = await seededShopContext({ history: true });
    const now = nowDate();
    const rows = await db
      .select({
        signedAt: courseFormRecords.signedAt,
        method: courseFormRecords.signatureMethod,
      })
      .from(courseFormRecords)
      .innerJoin(bookings, eq(bookings.id, courseFormRecords.bookingId))
      .where(
        and(
          eq(courseFormRecords.shopId, shop.id),
          eq(courseFormRecords.signatureMethod, "in_person_attested"),
        ),
      );
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows.map((row) => row.signedAt.getTime())).size).toBe(rows.length);
    for (const row of rows) {
      expect(row.signedAt.getTime()).toBeLessThanOrEqual(now.getTime());
      const { hour } = utcToWallTime(row.signedAt, DEMO_SHOP_TIMEZONE);
      expect(hour).toBeGreaterThanOrEqual(8);
      expect(hour).toBeLessThan(18);
    }
  });
});
