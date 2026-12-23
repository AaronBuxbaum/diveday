import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, courses, tripAssignments, tripsWithDeleted } from "@/db/schema";
import {
  courseCodesByBooking,
  issueCourseCode,
  recordCourseCodes,
} from "@/db/training/course-codes";
import { createTrip, listStaff } from "@/db/trips/trips";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  setBookingDietaryNote,
  splitBookingIdentity,
} from "./bookings";

const ctx = fileScopedShopContext();

async function departure() {
  const startsAt = new Date(nowDate().getTime() + 480 * HOUR_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: "Reopened",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    plannedDives: 1,
  });
  if (!trip) throw new Error("createTrip refused");
  return trip.id;
}

async function reopen(
  seat: { tripId: string; bookingId: string; personId: string },
  typedName: string,
) {
  await cancelBooking(ctx.db, ctx.shop.id, seat.bookingId);
  const reopened = await createBooking(ctx.db, {
    actor: "staff",
    shopId: ctx.shop.id,
    tripId: seat.tripId,
    personId: seat.personId,
    fromNameMatch: { typedName },
  });
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(reopened.bookingId).toBe(seat.bookingId);
  return reopened.identityUnconfirmed;
}

describe("reopening a diver's cancelled seat", () => {
  it.each([
    { typedName: "Tom Marsh", held: true, dietaryNote: null, code: null },
    {
      typedName: "Ines Flyhome",
      held: false,
      dietaryNote: "Vegan",
      code: "INES-CODE",
    },
  ])(
    "as $typedName: held is $held, and the earlier answers and eLearning code follow",
    async ({ typedName, held, dietaryNote, code }) => {
      const { db, shop } = ctx;
      const shopId = shop.id;
      const [course] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(and(eq(courses.shopId, shopId), eq(courses.isIntroCourse, true)))
        .limit(1);
      if (!course) throw new Error("no course");
      const tripId = await departure();
      const booked = await createBooking(db, {
        actor: "staff",
        shopId,
        tripId,
        fullName: "Ines Flyhome",
        email: "ines-held-reopen@example.com",
      });
      if (!booked.ok) throw new Error(booked.reason);
      const { bookingId, personId } = booked;
      const staff = await listStaff(db, shopId);
      const instructor = staff.find((one) => one.roles.includes("instructor"));
      if (!instructor) throw new Error("no instructor");
      await db.insert(tripAssignments).values({ shopId, tripId, personId: instructor.person.id });
      await db
        .update(tripsWithDeleted)
        .set({ courseId: course.id, lunchAboard: true })
        .where(eq(tripsWithDeleted.id, tripId));
      await setBookingDietaryNote(db, { shopId, bookingId, note: "Vegan" });
      await recordCourseCodes(db, { shopId, courseId: course.id, text: "INES-CODE" });
      expect(await issueCourseCode(db, { shopId, bookingId, staffPersonId: null })).toMatchObject({
        ok: true,
      });

      expect(await reopen({ tripId, bookingId, personId }, typedName)).toBe(held);

      const [row] = await db
        .select({ dietaryNote: bookings.dietaryNote })
        .from(bookings)
        .where(eq(bookings.id, bookingId));
      expect(row).toEqual({ dietaryNote });
      const codes = await courseCodesByBooking(db, { shopId, bookingIds: [bookingId] });
      expect(codes.get(bookingId) ?? null).toBe(code);
    },
  );
});

it("parts the earlier companions when a reopened lead is split off", async () => {
  const { db, shop } = ctx;
  const tripId = await departure();
  const seat = { actor: "public", shopId: shop.id, tripId } as const;
  const party = await createBookingParty(db, [
    { ...seat, fullName: "Ines Flyhome", email: "ines-lead-reopen@example.com" },
    { ...seat, fullName: "Leo Flyhome" },
  ]);
  if (!party.ok) throw new Error("party refused");
  const [lead, companion] = party.bookings;
  if (!lead || !companion) throw new Error("party is short");
  const leadOf = async () => {
    const [row] = await db
      .select({ lead: bookings.partyLeadBookingId })
      .from(bookings)
      .where(eq(bookings.id, companion.bookingId));
    return row?.lead;
  };
  expect(await reopen({ tripId, ...lead }, "Tom Marsh")).toBe(true);
  expect(await leadOf()).toBe(lead.bookingId);

  const [staffer] = await listStaff(db, shop.id);
  if (!staffer) throw new Error("no staff");
  expect(
    await splitBookingIdentity(db, {
      shopId: shop.id,
      bookingId: lead.bookingId,
      actorPersonId: staffer.person.id,
      fullName: "Tom Marsh",
      adultAttested: true,
    }),
  ).toMatchObject({ ok: true });
  expect(await leadOf()).toBeNull();
});
