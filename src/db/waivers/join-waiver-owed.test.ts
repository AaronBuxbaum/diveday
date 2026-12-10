import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, tripRequirements, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { WAIVER_SIGNATURE_VALIDITY_MS } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import { joinWaiverOwed } from "./join-waiver-owed";
import { completeWaiver, issueWaiverRequest } from "./waivers";

const ctx = fileScopedShopContext({ realShop: true });

async function seat(tripIndex = 0, participantType: ParticipantType = "diver") {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id))[tripIndex];
  if (!trip) throw new Error("demo trip missing");
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: "nora.owed@example.com",
    participantType,
  });
  if (!outcome.ok) throw new Error(`booking failed: ${outcome.reason}`);
  return { db, shop, tripId: trip.id, bookingId: outcome.bookingId };
}

async function sign(bookingId: string, signedAt?: Date) {
  const { db, shop } = ctx;
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  await completeWaiver(db, issued.key, {
    signerName: "Nora Quinn",
    agreed: true,
    medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
  });
  if (signedAt) {
    await db
      .update(waiverRecords)
      .set({ signedAt, completedAt: signedAt })
      .where(eq(waiverRecords.id, issued.recordId));
  }
  return issued.recordId;
}

/**
 * A referral a physician cleared on an evaluation dated past the release's
 * year, on a signature given today: the signature stands, the medical does not.
 */
async function signClearedOnStaleEvaluation(bookingId: string) {
  const recordId = await sign(bookingId);
  const [staffer] = await listStaff(ctx.db, ctx.shop.id);
  if (!staffer) throw new Error("expected seeded staff");
  await ctx.db
    .update(waiverRecords)
    .set({
      status: "medical_review",
      medicalReviewRequired: true,
      medicalClearedAt: nowDate(),
      medicalClearedByPersonId: staffer.person.id,
      medicalClearancePhysicianName: "Dr. Imani Hale",
      medicalClearanceEvaluatedOn: longAgo().toISOString().slice(0, 10),
    })
    .where(eq(waiverRecords.id, recordId));
}

/** The answer the whole-roster readiness read gives, which the light read must match. */
async function readinessOwes(bookingId: string) {
  const { db, shop } = ctx;
  const [held] = await db
    .select({ at: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  const codes = (await getBookingReadiness(db, shop.id, bookingId))?.blockers.map((b) => b.code);
  const unsigned = ["waiver_not_sent", "waiver_lapsed", "waiver_runs_out"].some((code) =>
    codes?.includes(code as never),
  );
  return unsigned && !held?.at;
}

async function expectOwed(bookingId: string, owed: boolean) {
  const { db, shop } = ctx;
  expect(await readinessOwes(bookingId)).toBe(owed);
  expect(await joinWaiverOwed(db, shop.id, bookingId)).toBe(owed);
}

const longAgo = () => new Date(nowDate().getTime() - WAIVER_SIGNATURE_VALIDITY_MS - 60_000);

/**
 * **Is a release owed to the diver who just joined?** The booking's own
 * question, asked in two statements instead of the whole roster's readiness
 * read, and answered exactly as readiness would.
 */
describe("joinWaiverOwed", () => {
  it("owes a release on a fresh seat of a departure that asks for one", async () => {
    const { bookingId } = await seat();
    await expectOwed(bookingId, true);
  });

  it("owes nothing while a release is already out", async () => {
    const { db, shop, bookingId } = await seat();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    expect(issued.ok).toBe(true);
    await expectOwed(bookingId, false);
  });

  it("owes nothing once the seat's release is signed", async () => {
    const { bookingId } = await seat();
    await sign(bookingId);
    await expectOwed(bookingId, false);
  });

  it("owes a fresh release when the seat's own signature has lapsed", async () => {
    const { bookingId } = await seat();
    await sign(bookingId, longAgo());
    await expectOwed(bookingId, true);
  });

  it("owes nothing on a second seat a current signature covers (sign-once)", async () => {
    const first = await seat(0);
    await sign(first.bookingId);
    const second = await seat(1);
    await expectOwed(second.bookingId, false);
  });

  it("owes a release on a second seat when the diver's only signature has lapsed", async () => {
    const first = await seat(0);
    await sign(first.bookingId, longAgo());
    const second = await seat(1);
    await expectOwed(second.bookingId, true);
  });

  it("owes a diver a fresh release when the physician's evaluation behind it has aged out", async () => {
    const { bookingId } = await seat();
    await signClearedOnStaleEvaluation(bookingId);
    await expectOwed(bookingId, true);
  });

  it("owes a rider nothing on that same release: a rider is not held to the medical", async () => {
    const { bookingId } = await seat(0, "rider");
    await signClearedOnStaleEvaluation(bookingId);
    await expectOwed(bookingId, false);
  });

  it("owes nothing on a held seat", async () => {
    const { db, bookingId } = await seat();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Quinn" })
      .where(eq(bookings.id, bookingId));
    await expectOwed(bookingId, false);
  });

  it("owes nothing on a departure that asks for no release", async () => {
    const { db, tripId, bookingId } = await seat();
    await db
      .update(tripRequirements)
      .set({ requiresWaiver: false })
      .where(eq(tripRequirements.tripId, tripId));
    await expectOwed(bookingId, false);
  });

  it("owes nothing on a departure whose requirements nobody configured", async () => {
    const { db, tripId, bookingId } = await seat();
    await db.delete(tripRequirements).where(eq(tripRequirements.tripId, tripId));
    await expectOwed(bookingId, false);
  });
});
