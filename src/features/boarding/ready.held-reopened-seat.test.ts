import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  selfCancelBooking,
  setBookingDietaryNote,
  setBookingHotelPickup,
  setBookingLastDived,
  setBookingPickupDetails,
} from "@/db/bookings/bookings";
import { bookings, courses, tripAssignments, tripsWithDeleted } from "@/db/schema/index";
import {
  courseCodesByBooking,
  issueCourseCode,
  recordCourseCodes,
} from "@/db/training/course-codes";
import { createTrip, listStaff } from "@/db/trips/trips";
import { issuePartySeatClaims } from "@/features/bookings/seat-claims";
import { recordCourseMaterialsDone } from "@/features/training/course-materials";
import {
  courseNextStepForBooking,
  recordCourseNextStep,
} from "@/features/training/course-next-step";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { getBookedCard, getReadyPageData } from "./ready";

const ctx = fileScopedShopContext();

async function reopenedAs(typedName: string) {
  const { db, shop } = ctx;
  const shopId = shop.id;
  const startsAt = new Date(nowDate().getTime() + 480 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId,
    title: "Reopened",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    plannedDives: 1,
  });
  if (!trip) throw new Error("createTrip refused");
  const own = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId: trip.id,
    fullName: "Ines Flyhome",
    email: "ines-reopen@example.com",
  });
  if (!own.ok) throw new Error(own.reason);
  const { bookingId } = own;
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.shopId, shopId), eq(courses.isIntroCourse, true)))
    .limit(1);
  const instructor = (await listStaff(db, shopId)).find((s) => s.roles.includes("instructor"));
  if (!course || !instructor) throw new Error("seed is missing an intro course or instructor");
  const staffPersonId = instructor.person.id;
  await db.insert(tripAssignments).values({ shopId, tripId: trip.id, personId: staffPersonId });
  await db
    .update(tripsWithDeleted)
    .set({ courseId: course.id, lunchAboard: true })
    .where(eq(tripsWithDeleted.id, trip.id));
  await setBookingHotelPickup(db, { shopId, bookingId, hotelPickupLocation: "Hilton, room 412" });
  await setBookingPickupDetails(db, { shopId, bookingId, pickupTime: "06:45" });
  await setBookingLastDived(db, { shopId, bookingId, band: "over_five_years" });
  await setBookingDietaryNote(db, { shopId, bookingId, note: "Vegan" });
  await recordCourseMaterialsDone(db, { shopId, bookingId, staffPersonId, done: true });
  await recordCourseNextStep(db, {
    shopId,
    bookingId,
    instructorPersonId: staffPersonId,
    note: "Ines: practice mask clearing",
  });
  await recordCourseCodes(db, { shopId, courseId: course.id, text: "INES-CODE" });
  expect(await issueCourseCode(db, { shopId, bookingId, staffPersonId })).toMatchObject({
    ok: true,
  });
  const at = nowDate();
  await db
    .update(bookings)
    .set({
      referredInAt: at,
      referredInByPersonId: staffPersonId,
      referralFormAt: at,
      referralFormByPersonId: staffPersonId,
      referralRecordAt: at,
      referralRecordByPersonId: staffPersonId,
    })
    .where(eq(bookings.id, bookingId));
  const before = await answersOn(bookingId);

  await cancelBooking(db, shopId, bookingId);
  const reopened = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId: trip.id,
    personId: own.personId,
    fromNameMatch: { typedName },
  });
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(reopened.bookingId).toBe(bookingId);
  return { bookingId, before, held: reopened.identityUnconfirmed };
}

async function answersOn(bookingId: string) {
  const { db, shop } = ctx;
  const [row] = await db
    .select({
      lastDivedBand: bookings.lastDivedBand,
      dietaryNote: bookings.dietaryNote,
      materialsDoneAt: bookings.courseMaterialsDoneAt,
      referredInAt: bookings.referredInAt,
      referralFormAt: bookings.referralFormAt,
      referralRecordAt: bookings.referralRecordAt,
    })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  const card = await getBookedCard(db, { shopId: shop.id, bookingId });
  const codes = await courseCodesByBooking(db, { shopId: shop.id, bookingIds: [bookingId] });
  return {
    ...row,
    pickup: card?.pickup,
    note: await courseNextStepForBooking(db, shop.id, bookingId),
    code: codes.get(bookingId) ?? null,
  };
}

describe("reopening a diver's cancelled seat", () => {
  it("starts blank when the seat is held, and never hands the seen eLearning code to anyone else", async () => {
    const { bookingId, held } = await reopenedAs("Tom Marsh");
    expect(held).toBe(true);
    expect(await answersOn(bookingId)).toEqual({
      lastDivedBand: null,
      dietaryNote: null,
      materialsDoneAt: null,
      referredInAt: null,
      referralFormAt: null,
      referralRecordAt: null,
      pickup: { time: null, location: null },
      note: null,
      code: null,
    });
    const page = await getReadyPageData(ctx.db, bookingId);
    expect(page).toMatchObject({ kind: "held", courseMaterialsDone: false, elearningCode: null });
    expect(JSON.stringify(page)).not.toContain("Hilton");
    expect(
      await issueCourseCode(ctx.db, { shopId: ctx.shop.id, bookingId, staffPersonId: null }),
    ).toEqual({ ok: false, reason: "none_left" });
  });

  it("keeps everything they told the shop when they rebook under their own name", async () => {
    const { bookingId, before, held } = await reopenedAs("Ines Flyhome");
    expect(held).toBe(false);
    expect(before).toMatchObject({
      dietaryNote: "Vegan",
      pickup: { time: "06:45", location: "Hilton, room 412" },
      note: { words: "Ines: practice mask clearing" },
    });
    expect(before.code).toBe("INES-CODE");
    expect(before.referralRecordAt).not.toBeNull();
    expect(await answersOn(bookingId)).toEqual(before);
  });
});

async function leadReopenedAs(typedName: string) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 480 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Party",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    plannedDives: 1,
  });
  if (!trip) throw new Error("createTrip refused");
  const seat = { actor: "public", shopId: shop.id, tripId: trip.id } as const;
  const party = await createBookingParty(db, [
    { ...seat, fullName: "Ines Flyhome", email: "ines-party@example.com" },
    { ...seat, fullName: "Mia Flyhome" },
  ]);
  if (!party.ok) throw new Error("party refused");
  const [lead, member] = party.bookings;
  if (!lead || !member) throw new Error("party is short");
  await cancelBooking(db, shop.id, lead.bookingId);
  const reopened = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    personId: lead.personId,
    fromNameMatch: { typedName },
  });
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(reopened.bookingId).toBe(lead.bookingId);
  const claims = await issuePartySeatClaims(db, {
    shopId: shop.id,
    leadBookingId: lead.bookingId,
  });
  return {
    leadId: lead.bookingId,
    memberId: member.bookingId,
    companions: claims.map((claim) => claim.seatName),
  };
}

describe("reopening a party lead's cancelled seat", () => {
  it("leaves the companions' seats alone when the seat is held", async () => {
    const { db, shop } = ctx;
    const { leadId, memberId, companions } = await leadReopenedAs("Tom Marsh");
    expect(companions).toEqual([]);
    const cancelled = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: leadId,
      withUnclaimedParty: true,
    });
    expect(cancelled).toMatchObject({ ok: true });
    const [row] = await db
      .select({ status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, memberId));
    expect(row?.status).toBe("booked");
  });

  it("keeps the party when the lead rebooks under their own name", async () => {
    expect((await leadReopenedAs("Ines Flyhome")).companions).toEqual(["Mia Flyhome"]);
  });
});
