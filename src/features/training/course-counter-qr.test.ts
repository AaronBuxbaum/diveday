import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { bookings, peopleWithRemoved, tripsWithDeleted } from "@/db/schema/index";
import { createCourseForm } from "@/db/training/course-forms";
import { setCourseFormRequirements } from "@/db/training/course-forms-requirements";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { issueCounterCourseForms } from "./course-counter-qr";

const ctx = fileScopedShopContext();

async function fixture() {
  const { db, shop } = ctx;
  const [seat] = await db
    .select({
      id: bookings.id,
      personId: bookings.personId,
      tripId: tripsWithDeleted.id,
      courseId: tripsWithDeleted.courseId,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        isNotNull(tripsWithDeleted.courseId),
        ne(bookings.status, "cancelled"),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, nowDate()),
      ),
    )
    .limit(1);
  if (!seat?.courseId) throw new Error("course seat missing");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("staff missing");
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: "1990-04-02" })
    .where(eq(peopleWithRemoved.id, seat.personId));
  await db.update(bookings).set({ identityUnconfirmedAt: null }).where(eq(bookings.id, seat.id));
  const form = await createCourseForm(db, {
    shopId: shop.id,
    title: "Course release",
    body: "I will follow the instructor's plan for every in-water session.",
    actorPersonId: staff.person.id,
  });
  expect(
    await setCourseFormRequirements(db, {
      shopId: shop.id,
      courseId: seat.courseId,
      formIds: [form.id],
      mayNarrow: true,
    }),
  ).toEqual({ ok: true });
  return { db, shop, seat };
}

describe("counter course-form handoff", () => {
  it("issues a forms-only capability for exactly the selected roster seat", async () => {
    const { db, shop, seat } = await fixture();
    const result = await issueCounterCourseForms(db, {
      shopId: shop.id,
      tripId: seat.tripId,
      bookingId: seat.id,
    });
    if (!result) throw new Error("eligible seat refused");
    expect(
      await verifyBookingCapability(db, { token: result.token, purpose: "course_forms" }),
    ).toMatchObject({ shopId: shop.id, bookingId: seat.id });
    expect(
      await verifyBookingCapability(db, { token: result.token, purpose: "readiness" }),
    ).toBeNull();
  });

  it("refuses a wrong trip, wrong shop, held seat and canceled seat", async () => {
    const { db, shop, seat } = await fixture();
    const input = { shopId: shop.id, tripId: seat.tripId, bookingId: seat.id };
    expect(
      await issueCounterCourseForms(db, {
        ...input,
        tripId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toBeNull();
    expect(
      await issueCounterCourseForms(db, {
        ...input,
        shopId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toBeNull();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, seat.id));
    expect(await issueCounterCourseForms(db, input)).toBeNull();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, status: "cancelled" })
      .where(eq(bookings.id, seat.id));
    expect(await issueCounterCourseForms(db, input)).toBeNull();
  });
});
