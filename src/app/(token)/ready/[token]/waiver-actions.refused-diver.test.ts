import { and, eq, isNull } from "drizzle-orm";
import "@/test/harness";
import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-i18n-request";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { deliverWaiverBatch } from "@/db/waivers/waiver-issue";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { nowDate } from "@/lib/time/clock";
import { medicalQuestionField, questionnaireForJurisdiction } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { medicalReferralAnswers } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";
import { completeWaiverFromReady, openWaiverFromReady } from "./waiver-actions";

const ctx = fileScopedShopContext();

async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
    throw error;
  }
  throw new Error("action returned without redirecting");
}

async function refusedDiverSeat(fullName: string, { signStepFirst }: { signStepFirst: boolean }) {
  const { db, shop } = ctx;
  const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"))?.person;
  if (!owner) throw new Error("demo owner missing");
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("seeded shop has no upcoming trip");
  const slug = fullName.toLowerCase().replace(/\W+/g, ".");
  const booked = await createBooking(db, {
    actor: "public",
    shopId: shop.id,
    tripId: trip.id,
    fullName,
    email: `${slug}@example.com`,
  });
  if (!booked.ok) throw new Error(`booking failed: ${booked.reason}`);
  const bookingId = booked.bookingId;
  const [seat] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("seat missing");
  const readiness = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId,
    purpose: "readiness",
  });
  if (!readiness) throw new Error("readiness unavailable");
  const liveRelease = async () =>
    (
      await db
        .select({ id: waiverRecords.id })
        .from(waiverRecords)
        .where(
          and(
            eq(waiverRecords.bookingId, bookingId),
            eq(waiverRecords.status, "pending"),
            isNull(waiverRecords.supersededAt),
          ),
        )
    )[0] ?? null;
  if (signStepFirst) await redirectedTo(async () => openWaiverFromReady(readiness.token));
  const signStep = await liveRelease();

  const disclosedAt = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
  const release = await issueWaiverRequest(db, {
    shopId: shop.id,
    personId: seat.personId,
    now: disclosedAt,
  });
  if (!release.ok) throw new Error(`release refused: ${release.reason}`);
  await completeWaiver(db, release.key, {
    signerName: fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now: disclosedAt,
  });
  const answered = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: seat.personId,
    recordedByPersonId: owner.id,
    evaluatedOn: disclosedAt.toISOString().slice(0, 10),
    physicianName: "Dr. Imani Reyes",
    now: new Date(disclosedAt.getTime() + 60_000),
  });
  expect(answered).toMatchObject({ ok: true });
  const blocked = async () =>
    (await getBookingReadiness(db, shop.id, bookingId))?.blockers.some(
      (blocker) => blocker.code === "medical_not_cleared",
    ) ?? false;
  expect(await blocked()).toBe(true);
  const signClean = async (recordId: string) => {
    const form = new FormData();
    for (const question of questionnaireForJurisdiction(shop.jurisdiction).questions) {
      if (!question.parentId) form.set(medicalQuestionField(question.id), "no");
    }
    form.set("signerName", fullName);
    form.set("acknowledged", "on");
    await redirectedTo(async () => completeWaiverFromReady(readiness.token, recordId, form));
    return !(await blocked());
  };
  const ownerSendsNewWaiver = () =>
    deliverWaiverBatch(db, shop.id, {
      bookingIds: [bookingId],
      channel: "link",
      actorPersonId: owner.id,
    });
  return { token: readiness.token, liveRelease, signStep, signClean, ownerSendsNewWaiver };
}

describe("a refused diver's own readiness link on another of their seats", () => {
  it("opens no fresh release that, signed clean, lifts the physician's no", async () => {
    const seat = await refusedDiverSeat("Rafe Refused", { signStepFirst: false });

    const opened = await redirectedTo(async () => openWaiverFromReady(seat.token));
    const drawn = await seat.liveRelease();
    const clearedToBoard = drawn ? await seat.signClean(drawn.id) : false;

    expect({ opened, releaseOpened: Boolean(drawn), clearedToBoard }).toEqual({
      opened: `/ready/${seat.token}?error=waiver`,
      releaseOpened: false,
      clearedToBoard: false,
    });
  });

  it("signs no release the confirmation opened before the physician said no", async () => {
    const seat = await refusedDiverSeat("Pia Prior", { signStepFirst: true });
    if (!seat.signStep) throw new Error("the Sign step opened no release");

    expect(await seat.signClean(seat.signStep.id)).toBe(false);
  });

  it("opens the release the owner's new waiver gave, and signed clean it boards the diver", async () => {
    const seat = await refusedDiverSeat("Noa Renewed", { signStepFirst: false });
    expect((await seat.ownerSendsNewWaiver()).links).toHaveLength(1);
    const given = await seat.liveRelease();

    const opened = await redirectedTo(async () => openWaiverFromReady(seat.token));

    expect({ opened, drawn: await seat.liveRelease() }).toEqual({
      opened: `/ready/${seat.token}/waiver`,
      drawn: given,
    });
    if (!given) throw new Error("the owner's new waiver opened no release");
    expect(await seat.signClean(given.id)).toBe(true);
  });
});
