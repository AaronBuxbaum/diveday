import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { planPartyTeams } from "@/db/boarding/buddy-teams";
import {
  cancelBooking,
  confirmBookingIdentity,
  createBooking,
  createBookingParty,
  previewPartyCancel,
  selfCancelBooking,
  setBookingDietaryNote,
  setBookingHotelPickup,
  setBookingLastDived,
  setBookingPickupDetails,
  splitBookingIdentity,
} from "@/db/bookings/bookings";
import {
  bookings,
  courses,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema/index";
import {
  courseCodesByBooking,
  issueCourseCode,
  recordCourseCodes,
} from "@/db/training/course-codes";
import { createTrip, listStaff } from "@/db/trips/trips";
import {
  getClaimPageState,
  issuePartySeatClaims,
  openMinorSeatWaiver,
  partySeatsKeptAfterLeadCancel,
  partySeatWaiverKey,
} from "@/features/bookings/seat-claims";
import { repointHeldBooking } from "@/features/people/identity-repoint";
import { recordCourseMaterialsDone } from "@/features/training/course-materials";
import {
  courseNextStepForBooking,
  recordCourseNextStep,
} from "@/features/training/course-next-step";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { getBookedCard, getReadyPageData } from "./ready";
import { markBookingRunningLate } from "./running-late";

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
    { ...seat, fullName: "Leo Flyhome" },
    { ...seat, fullName: "Mia Flyhome", minorDeclared: true },
  ]);
  if (!party.ok) throw new Error("party refused");
  const [lead, leo, member] = party.bookings;
  if (!lead || !leo || !member) throw new Error("party is short");
  const leadId = lead.bookingId;
  const claims = () => issuePartySeatClaims(db, { shopId: shop.id, leadBookingId: leadId });
  const memberToken = (await claims()).find((claim) => claim.bookingId === member.bookingId)?.claim
    ?.token;
  if (!memberToken) throw new Error("no claim link");
  await cancelBooking(db, shop.id, leadId);
  const reopened = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    personId: lead.personId,
    fromNameMatch: { typedName },
  });
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(reopened.bookingId).toBe(leadId);
  return {
    leadId,
    leoId: leo.bookingId,
    memberId: member.bookingId,
    memberToken,
    tripId: trip.id,
    startsAt,
    companions: async () => (await claims()).map((claim) => claim.seatName),
  };
}

async function partyKeys(party: { tripId: string; leoId: string; memberId: string }) {
  const { parties } = await planPartyTeams(ctx.db, ctx.shop.id, party.tripId);
  return [parties.get(party.leoId), parties.get(party.memberId)];
}

describe("reopening a party lead's cancelled seat", () => {
  it("shows the held seat no companion, and its cancel leaves them booked", async () => {
    const { db, shop } = ctx;
    const { leadId, leoId, memberId, companions } = await leadReopenedAs("Tom Marsh");
    const lead = { shopId: shop.id, leadBookingId: leadId };
    expect(await companions()).toEqual([]);
    expect(await previewPartyCancel(db, { ...lead, now: nowDate() })).toEqual({
      goes: 0,
      stays: 0,
    });
    const minor = { ...lead, seatBookingId: memberId };
    expect(await openMinorSeatWaiver(db, minor)).toEqual({ ok: false });
    expect(await partySeatWaiverKey(db, minor)).toBeNull();
    expect(
      await selfCancelBooking(db, {
        shopId: shop.id,
        bookingId: leadId,
        withUnclaimedParty: true,
      }),
    ).toEqual({ ok: true });
    expect(await partySeatsKeptAfterLeadCancel(db, lead)).toEqual([]);
    expect(await companions()).toEqual([]);
    const rows = await db
      .select({ status: bookings.status })
      .from(bookings)
      .where(inArray(bookings.id, [leoId, memberId]));
    expect(rows).toEqual([{ status: "booked" }, { status: "booked" }]);
  });

  it("keeps the companions' own claim links and their party", async () => {
    const party = await leadReopenedAs("Tom Marsh");
    expect(await getClaimPageState(ctx.db, party.memberToken)).toMatchObject({
      kind: "claimable",
      data: { parentCanSign: false },
    });
    expect(await partyKeys(party)).toEqual([party.leadId, party.leadId]);
  });

  it("marks only the held seat late from its own link", async () => {
    const { db, shop } = ctx;
    const { leadId, leoId, memberId, startsAt } = await leadReopenedAs("Tom Marsh");
    const now = new Date(startsAt.getTime() - HOUR_MS / 2);
    expect(
      await markBookingRunningLate(db, { shopId: shop.id, bookingId: leadId, now }),
    ).toMatchObject({ status: "marked" });
    const rows = await db
      .select({ lateAt: bookings.runningLateAt })
      .from(bookings)
      .where(inArray(bookings.id, [leoId, memberId]));
    expect(rows).toEqual([{ lateAt: null }, { lateAt: null }]);
  });

  it("gives the lead their party back when the desk confirms them", async () => {
    const { db, shop } = ctx;
    const { leadId, companions } = await leadReopenedAs("Tom Marsh");
    const actorPersonId = await staffer();
    expect(
      await confirmBookingIdentity(db, { shopId: shop.id, bookingId: leadId, actorPersonId }),
    ).toBe(true);
    expect(await companions()).toEqual(["Leo Flyhome", "Mia Flyhome"]);
  });

  it("parts the companions from the held diver when the desk splits them off", async () => {
    const { db, shop } = ctx;
    const party = await leadReopenedAs("Tom Marsh");
    expect(await splitOff(party.leadId)).toMatchObject({ ok: true });
    expect(await party.companions()).toEqual([]);
    expect(await partyKeys(party)).not.toContain(party.leadId);
    expect(
      await selfCancelBooking(db, {
        shopId: shop.id,
        bookingId: party.leadId,
        withUnclaimedParty: true,
      }),
    ).toEqual({ ok: true, party: { cancelled: [], stayed: [] } });
  });

  it("parts the companions when the desk re-points the seat to a namesake", async () => {
    const { db, shop } = ctx;
    const [namesake] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Ines Flyhome", email: "ines-namesake@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!namesake) throw new Error("no namesake");
    await db.insert(personRoles).values({ personId: namesake.id, role: "diver" });
    const { leadId, leoId, memberId, companions } = await leadReopenedAs("Ines Flyhome");
    const seat = { shopId: shop.id, bookingId: leadId };
    const actorPersonId = await staffer();
    expect(
      await repointHeldBooking(db, { ...seat, actorPersonId, toPersonId: namesake.id }),
    ).toMatchObject({ ok: true });
    expect(await confirmBookingIdentity(db, { ...seat, actorPersonId })).toBe(true);
    expect(await companions()).toEqual([]);
    await selfCancelBooking(db, { ...seat, withUnclaimedParty: true });
    const rows = await db
      .select({ status: bookings.status })
      .from(bookings)
      .where(inArray(bookings.id, [leoId, memberId]));
    expect(rows).toEqual([{ status: "booked" }, { status: "booked" }]);
  });

  it("keeps the party when the lead rebooks under their own name", async () => {
    const { companions } = await leadReopenedAs("Ines Flyhome");
    expect(await companions()).toEqual(["Leo Flyhome", "Mia Flyhome"]);
  });
});

async function staffer() {
  const [someone] = await listStaff(ctx.db, ctx.shop.id);
  if (!someone) throw new Error("no staff");
  return someone.person.id;
}

async function splitOff(bookingId: string) {
  return splitBookingIdentity(ctx.db, {
    shopId: ctx.shop.id,
    bookingId,
    actorPersonId: await staffer(),
    fullName: "Tom Marsh",
    adultAttested: true,
  });
}

it("leaves a split diver the friends they booked themselves", async () => {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 480 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Own party",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    plannedDives: 1,
  });
  if (!trip) throw new Error("createTrip refused");
  const seat = { actor: "public", shopId: shop.id, tripId: trip.id } as const;
  const party = await createBookingParty(db, [
    { ...seat, fullName: "Tom Marsh", email: "tom-party@example.com" },
    { ...seat, fullName: "Ana Marsh" },
  ]);
  if (!party.ok) throw new Error("party refused");
  const leadId = party.bookings[0]?.bookingId;
  if (!leadId) throw new Error("no lead");
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Marsh" })
    .where(eq(bookings.id, leadId));
  expect(await splitOff(leadId)).toMatchObject({ ok: true });
  const claims = await issuePartySeatClaims(db, { shopId: shop.id, leadBookingId: leadId });
  expect(claims.map((claim) => claim.seatName)).toEqual(["Ana Marsh"]);
});
