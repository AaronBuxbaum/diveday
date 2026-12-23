import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { waiverRecords } from "@/db/schema";
import { recheckWaiverSeals } from "@/db/waivers/waiver-seal-checks";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { diverTranslator } from "@/i18n/messages";
import { reminderActionText } from "@/i18n/reminder-labels";
import { fileScopedShopContext } from "@/test/db";
import { clearAnswers, waiverContextFor } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { aTripRequirement } from "@/test/trip-requirement";
import { calculateReadiness } from "./readiness";
import { buildDiverChecklist, reminderReadiness } from "./readiness-summary";

const waiverContext = waiverContextFor(fileScopedShopContext());
const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: null,
  requiredSpecialties: [],
});

const lines = (readiness: Parameters<typeof buildDiverChecklist>[1]) =>
  reminderReadiness(
    buildDiverChecklist(requirement, readiness, { participantType: "diver" }),
  ).outstanding.map((code) => reminderActionText(diverTranslator("en-US"), code));

it("asks a diver already sent the fresh waiver only to sign it", async () => {
  const { db, shop, trip, booking, person } = await waiverContext();
  await upsertTripRequirements(db, {
    shopId: shop.id,
    tripId: trip.id,
    requiresWaiver: true,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });
  const first = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
  if (!first.ok) throw new Error(first.reason);
  const done = await completeWaiver(db, first.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: clearAnswers,
  });
  if (!done.ok) throw new Error("completion failed");
  await db
    .update(waiverRecords)
    .set({ templateBody: "A release nobody agreed to." })
    .where(eq(waiverRecords.id, first.recordId));
  await recheckWaiverSeals(db, { now: new Date("2099-01-01T00:00:00.000Z") });
  const fresh = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
  if (!fresh.ok) throw new Error(fresh.reason);

  const readiness = await getBookingReadiness(db, shop.id, booking.id);
  if (!readiness) throw new Error("no readiness");
  expect(readiness.blockers.map((blocker) => blocker.code).sort()).toEqual([
    "waiver_pending",
    "waiver_seal_failed",
  ]);
  expect(lines(readiness)).toEqual(["Sign your waiver"]);
});

it("never prints one line twice", () => {
  const readiness = calculateReadiness({
    participantType: "diver",
    timezone: "UTC",
    requirement,
    waiver: null,
    waiverSealFailed: true,
    certifications: [],
  });
  expect(lines(readiness)).toEqual(["Ask us for your waiver"]);
});
