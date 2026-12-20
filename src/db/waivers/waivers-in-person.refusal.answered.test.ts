import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { bookings, waiverRecords } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import {
  clearAnswers,
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { completeWaiver } from "./waivers-completion";
import { recordInPersonWaiver } from "./waivers-in-person";
import { recordMedicalEvaluation } from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);
const minute = 60_000;
type Ctx = Awaited<ReturnType<typeof waiverContext>>;

async function signSeat(
  context: Ctx,
  person: { id: string; fullName: string },
  bookingId: string,
  at: Date,
  answers: typeof clearAnswers,
) {
  const { db, shop } = context;
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId, now: at });
  if (!issued.ok) throw new Error(`link refused: ${issued.reason}`);
  const done = await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: answers,
    now: at,
  });
  if (!done.ok) throw new Error(`sign failed: ${JSON.stringify(done)}`);
}

async function ownerOf(context: Ctx) {
  const staff = await listStaff(context.db, context.shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("demo owner missing");
  return owner;
}

async function divemasterOf(context: Ctx) {
  const staff = await listStaff(context.db, context.shop.id);
  const divemaster = staff.find((row) => row.roles.includes("divemaster"))?.person;
  if (!divemaster) throw new Error("demo divemaster missing");
  return divemaster;
}

async function refuseSeat(
  context: Ctx,
  person: { id: string; fullName: string },
  bookingId: string,
  at: Date,
) {
  await signSeat(context, person, bookingId, at, medicalReferralAnswers);
  const owner = await ownerOf(context);
  const answered = await recordMedicalEvaluation(context.db, {
    outcome: "not_cleared",
    shopId: context.shop.id,
    timeZone: context.shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: "2026-07-18",
    physicianName: "Dr. Imani Reyes",
    now: new Date(at.getTime() + minute),
  });
  if (!answered.ok) throw new Error(`refusal not recorded: ${answered.reason}`);
}

async function secondSeat(context: Ctx, title: string) {
  const { db, shop, person } = context;
  const startsAt = new Date(now.getTime() + 7 * 24 * 60 * minute);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * minute),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip insert failed");
  const [seat] = await db
    .insert(bookings)
    .values({
      bookedAs: "diver",
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
      status: "booked",
    })
    .returning();
  if (!seat) throw new Error("booking insert failed");
  return seat;
}

async function blocked(context: Ctx, tripId: string, bookingId: string) {
  const rows = await listTripReadiness(context.db, context.shop.id, tripId);
  const row = rows.find((entry) => entry.booking.id === bookingId);
  if (!row) throw new Error("seat row missing");
  return row.readiness.blockers.some(
    (blocker) => blocker.code === "medical_not_cleared" || blocker.code === "medical_review",
  );
}

async function deskPapers(context: Ctx, personId: string) {
  return context.db
    .select({ id: waiverRecords.id, supersededAt: waiverRecords.supersededAt })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, context.shop.id),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.signedVia, "desk"),
      ),
    );
}

describe("paper over a refusal, once the refusal is answered", () => {
  it("a second press of the diver record's paper, after the first cleared the refusal, answers 'already signed'", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const older = await secondSeat(context, "Signed clean before the refusal");
    await signSeat(context, person, older.id, now, clearAnswers);
    await refuseSeat(context, person, booking.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    const press = (at: number) =>
      recordInPersonWaiver(db, {
        shopId: shop.id,
        subject: { personId: person.id },
        recordedByPersonId: divemaster.id,
        medicalAttested: true,
        now: new Date(now.getTime() + at * minute),
      });
    const first = await press(10);
    const second = await press(11);

    expect({
      first,
      second,
      deskPapers: (await deskPapers(context, person.id)).length,
      refusedSeatBlocked: await blocked(context, booking.tripId, booking.id),
    }).toMatchObject({
      first: { ok: true, alreadySigned: false },
      second: { ok: true, alreadySigned: true },
      deskPapers: 1,
      refusedSeatBlocked: false,
    });
  });

  it("a second press on the refused seat's roster row answers 'already signed'", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const older = await secondSeat(context, "Signed clean before the refusal, roster");
    await signSeat(context, person, older.id, now, clearAnswers);
    await refuseSeat(context, person, booking.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    const press = (at: number) =>
      recordInPersonWaiver(db, {
        shopId: shop.id,
        subject: { bookingId: booking.id },
        recordedByPersonId: divemaster.id,
        medicalAttested: true,
        now: new Date(now.getTime() + at * minute),
      });
    const first = await press(10);
    const second = await press(11);
    expect({ first, second }).toMatchObject({
      first: { ok: true, alreadySigned: false },
      second: { ok: true, alreadySigned: true },
    });
  });

  it("an unanswered referral newer than a clean seat still answers 'already signed' and the seat stays blocked", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const older = await secondSeat(context, "Signed clean before the referral");
    await signSeat(context, person, older.id, now, clearAnswers);
    await signSeat(
      context,
      person,
      booking.id,
      new Date(now.getTime() + 2 * minute),
      medicalReferralAnswers,
    );

    const divemaster = await divemasterOf(context);
    const viaSeat = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: older.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const viaRecord = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 11 * minute),
    });
    const liveReferral = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.personId, person.id),
          eq(waiverRecords.status, "medical_review"),
          isNull(waiverRecords.supersededAt),
        ),
      );
    expect({
      viaSeat,
      viaRecord,
      liveReferral: liveReferral.length,
      deskPapers: (await deskPapers(context, person.id)).length,
      olderSeatBlocked: await blocked(context, older.tripId, older.id),
      referredSeatBlocked: await blocked(context, booking.tripId, booking.id),
    }).toMatchObject({
      viaSeat: { ok: true, alreadySigned: true },
      viaRecord: { ok: true, alreadySigned: true },
      liveReferral: 1,
      deskPapers: 0,
      olderSeatBlocked: true,
      referredSeatBlocked: true,
    });
  });
});
