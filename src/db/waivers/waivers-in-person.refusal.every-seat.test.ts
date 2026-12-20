import { and, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getTripManifest } from "@/db/boarding/manifests/build";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { bookings, waiverRecords } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { medicalWarningDays } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import {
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

async function refuseSeat(
  context: Awaited<ReturnType<typeof waiverContext>>,
  bookingId: string,
  at: Date,
) {
  const { db, shop, person } = context;
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("demo owner missing");
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId,
    actorPersonId: owner.id,
    now: at,
  });
  if (!issued.ok) throw new Error(`link refused: ${issued.reason}`);
  await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now: at,
  });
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

async function divemasterOf(context: Awaited<ReturnType<typeof waiverContext>>) {
  const staff = await listStaff(context.db, context.shop.id);
  const divemaster = staff.find((row) => row.roles.includes("divemaster"))?.person;
  if (!divemaster) throw new Error("demo divemaster missing");
  return divemaster;
}

describe("paper over a physician's refusal at the dock", () => {
  it("the live manifest and the offline copy's warning days still name the refusal", async () => {
    const context = await waiverContext();
    const { db, shop, booking } = context;
    await refuseSeat(context, booking.id, now);
    const divemaster = await divemasterOf(context);

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 5 * minute),
    });
    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });

    const diver = (await getTripManifest(db, shop.id, booking.tripId))?.divers.find(
      (row) => row.bookingId === booking.id,
    );
    expect(diver?.readiness.blockers).not.toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
    expect(diver?.medicalWaiver?.overriddenRefusal).toBeTruthy();
    expect(medicalWarningDays(diver?.medicalWaiver, shop.timezone)).toMatchObject({
      refusedOn: "2026-07-18",
    });
  });

  it("one paper from the diver's record clears every seat a physician refused, as it clears every booking", async () => {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    await refuseSeat(context, booking.id, now);

    const startsAt = new Date(now.getTime() + 7 * 24 * 60 * minute);
    const nextTrip = await createTrip(db, {
      shopId: shop.id,
      title: "Second refused seat",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * minute),
      capacity: 8,
      plannedDives: 2,
    });
    if (!nextTrip) throw new Error("trip insert failed");
    const [second] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: nextTrip.id,
        personId: person.id,
        status: "booked",
      })
      .returning();
    if (!second) throw new Error("booking insert failed");
    await refuseSeat(context, second.id, new Date(now.getTime() + 2 * minute));

    const divemaster = await divemasterOf(context);
    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });

    const notCleared = async (seat: string) =>
      ((await getBookingReadiness(db, shop.id, seat))?.blockers ?? []).some(
        (blocker) => blocker.code === "medical_not_cleared",
      );
    expect({ first: await notCleared(booking.id), second: await notCleared(second.id) }).toEqual({
      first: false,
      second: false,
    });
  });

  async function twoRefusedSeats() {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    await refuseSeat(context, booking.id, now);
    const startsAt = new Date(now.getTime() + 7 * 24 * 60 * minute);
    const nextTrip = await createTrip(db, {
      shopId: shop.id,
      title: "Another refused seat",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * minute),
      capacity: 8,
      plannedDives: 2,
    });
    if (!nextTrip) throw new Error("trip insert failed");
    const [second] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: nextTrip.id,
        personId: person.id,
        status: "booked",
      })
      .returning();
    if (!second) throw new Error("booking insert failed");
    await refuseSeat(context, second.id, new Date(now.getTime() + 2 * minute));
    const refusalLive = async () =>
      Object.fromEntries(
        (
          await db
            .select({
              bookingId: waiverRecords.bookingId,
              supersededAt: waiverRecords.supersededAt,
            })
            .from(waiverRecords)
            .where(
              and(
                eq(waiverRecords.personId, person.id),
                isNotNull(waiverRecords.medicalClearanceDeclinedAt),
              ),
            )
        ).map((row) => [row.bookingId === booking.id ? "first" : "second", !row.supersededAt]),
      );
    return { ...context, second, refusalLive, divemaster: await divemasterOf(context) };
  }

  it("paper from the diver's record retires the refusal on every seat", async () => {
    const { db, shop, person, refusalLive, divemaster } = await twoRefusedSeats();
    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    expect(await refusalLive()).toEqual({ first: false, second: false });
  });

  it("paper on one seat retires that seat's refusal and leaves the other seat's standing", async () => {
    const { db, shop, booking, refusalLive, divemaster } = await twoRefusedSeats();
    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: new Date(now.getTime() + 10 * minute),
    });
    expect(await refusalLive()).toEqual({ first: false, second: true });
  });
});
