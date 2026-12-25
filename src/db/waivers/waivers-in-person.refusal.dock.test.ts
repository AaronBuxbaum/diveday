import { and, desc, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { waiverRecords, waiverTemplates } from "@/db/schema";
import { createTrip, getTripRoster, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking } from "@/test/rows";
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
  const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("demo owner missing");
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId,
    actorPersonId: owner.id,
    now: at,
  });
  if (!issued.ok) throw new Error(`link refused: ${issued.reason}`);
  const done = await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: answers,
    now: at,
  });
  if (!done.ok) throw new Error(`sign failed: ${JSON.stringify(done)}`);
}

async function refuseSeat(
  context: Ctx,
  person: { id: string; fullName: string },
  bookingId: string,
  at: Date,
) {
  const { db, shop } = context;
  await signSeat(context, person, bookingId, at, medicalReferralAnswers);
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("demo owner missing");
  const answered = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: "2026-07-18",
    physicianName: "Dr. Imani Reyes",
    now: new Date(at.getTime() + minute),
  });
  if (!answered.ok) throw new Error(`refusal not recorded: ${answered.reason}`);
}

async function divemasterOf(context: Ctx) {
  const staff = await listStaff(context.db, context.shop.id);
  const divemaster = staff.find((row) => row.roles.includes("divemaster"))?.person;
  if (!divemaster) throw new Error("demo divemaster missing");
  return divemaster;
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
  const seat = await insertBooking(
    db,
    { shopId: shop.id, tripId: trip.id, personId: person.id },
    { status: "booked" },
  );
  return seat;
}

async function seatRow(context: Ctx, tripId: string, bookingId: string) {
  const rows = await listTripReadiness(context.db, context.shop.id, tripId);
  const row = rows.find((entry) => entry.booking.id === bookingId);
  if (!row) throw new Error("seat row missing");
  return row;
}

describe("paper over a refusal, as the dock sees it", () => {
  it("the person path retires no other diver's refusal in the same shop", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person, trip } = context;
    const roster = await getTripRoster(db, shop.id, trip.id);
    await refuseSeat(context, person, booking.id, now);
    const other = roster.find((entry) => entry.person.id !== person.id);
    if (!other) throw new Error("second diver missing");
    const theirTrip = await createTrip(db, {
      shopId: shop.id,
      title: "The other diver's refused seat",
      startsAt: new Date(now.getTime() + 3 * 24 * 60 * minute),
      endsAt: new Date(now.getTime() + 3 * 24 * 60 * minute + 4 * 60 * minute),
      capacity: 8,
      plannedDives: 2,
    });
    if (!theirTrip) throw new Error("trip insert failed");
    const theirSeat = await insertBooking(
      db,
      { shopId: shop.id, tripId: theirTrip.id, personId: other.person.id },
      { status: "booked" },
    );
    await refuseSeat(context, other.person, theirSeat.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });

    const otherLive = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.personId, other.person.id),
          eq(waiverRecords.status, "medical_review"),
          isNull(waiverRecords.supersededAt),
        ),
      );
    expect(otherLive).toHaveLength(1);
    const otherRow = await seatRow(context, theirTrip.id, theirSeat.id);
    expect(otherRow.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
  });

  it("after one paper from the record, every refused seat boards with the refusal still named", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person, trip } = context;
    await refuseSeat(context, person, booking.id, now);
    const second = await secondSeat(context, "Second refused seat");
    await refuseSeat(context, person, second.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    for (const [tripId, bookingId] of [
      [trip.id, booking.id],
      [second.tripId, second.id],
    ] as const) {
      const row = await seatRow(context, tripId, bookingId);
      expect(row.readiness.blockers).not.toContainEqual(
        expect.objectContaining({ code: "medical_not_cleared" }),
      );
      expect(row.overriddenRefusal).toBeTruthy();
    }
  });

  it("asks for a fresh signature once the shop's terms move past the paper that answered a refusal", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person, trip } = context;
    await refuseSeat(context, person, booking.id, now);
    const divemaster = await divemasterOf(context);
    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const standing = async () => (await seatRow(context, trip.id, booking.id)).seatWaiver;
    expect(await standing()).toMatchObject({ standing: "signed", control: "signed" });
    const [terms] = await db
      .select()
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, shop.id))
      .orderBy(desc(waiverTemplates.version))
      .limit(1);
    if (!terms) throw new Error("the demo shop has a release");
    await db.insert(waiverTemplates).values({
      shopId: shop.id,
      title: terms.title,
      body: terms.body,
      version: terms.version + 1,
      materialGeneration: terms.materialGeneration + 1,
    });
    expect(await standing()).toMatchObject({
      standing: "medical_not_cleared",
      control: "lapsed",
      refusalRetired: true,
    });
  });

  it("a seat that reads refused from another seat's 'no' is cleared by the paper the roster now offers on it", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const second = await secondSeat(context, "Signed clean before the refusal");
    await signSeat(context, person, second.id, now, clearAnswers);
    await refuseSeat(context, person, booking.id, new Date(now.getTime() + 2 * minute));

    const before = await seatRow(context, second.tripId, second.id);
    expect(before.seatWaiver).toMatchObject({
      standing: "medical_not_cleared",
      refusalRetired: false,
    });

    const divemaster = await divemasterOf(context);
    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: second.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const after = await seatRow(context, second.tripId, second.id);
    expect({
      outcome,
      blocked: after.readiness.blockers.some((blocker) => blocker.code === "medical_not_cleared"),
    }).toMatchObject({ outcome: { ok: true, alreadySigned: false }, blocked: false });
  });

  it("from the diver's record, the same diver's older clean seat does not answer 'already signed' over the refusal", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const second = await secondSeat(context, "Signed clean before the refusal, record path");
    await signSeat(context, person, second.id, now, clearAnswers);
    await refuseSeat(context, person, booking.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const refused = await seatRow(context, booking.tripId, booking.id);
    expect({
      outcome,
      blocked: refused.readiness.blockers.some((blocker) => blocker.code === "medical_not_cleared"),
    }).toMatchObject({ outcome: { ok: true, alreadySigned: false }, blocked: false });
  });

  it("a seat refused by a 'no' signed the same instant as its clean release takes the paper", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    const second = await secondSeat(context, "Signed clean the same instant as the refusal");
    await signSeat(context, person, second.id, now, clearAnswers);
    await refuseSeat(context, person, booking.id, now);
    const blockedBefore = (
      await seatRow(context, second.tripId, second.id)
    ).readiness.blockers.some((blocker) => blocker.code === "medical_not_cleared");

    const divemaster = await divemasterOf(context);
    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: second.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    const after = await seatRow(context, second.tripId, second.id);
    expect({
      blockedBefore,
      outcome,
      blocked: after.readiness.blockers.some((blocker) => blocker.code === "medical_not_cleared"),
    }).toMatchObject({
      blockedBefore: true,
      outcome: { ok: true, alreadySigned: false },
      blocked: false,
    });
  });
});
