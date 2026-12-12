import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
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
const later = new Date(now.getTime() + 120_000);

async function seatRefusedByAPhysician() {
  const context = await waiverContext();
  const { db, shop, booking, person } = context;
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
  if (!issued.ok) throw new Error("expected a waiver link");
  await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now,
  });
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const divemaster = staff.find((row) => row.roles.includes("divemaster"))?.person;
  if (!owner || !divemaster) throw new Error("demo staff missing");
  await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: "2026-07-18",
    physicianName: "Dr. Imani Reyes",
    now: new Date(now.getTime() + 60_000),
  });
  return { ...context, divemaster };
}

describe("a paper waiver on a seat whose live release a physician refused", () => {
  it("says the refusal stands instead of reporting a signature it never wrote", async () => {
    const { db, shop, booking, divemaster } = await seatRefusedByAPhysician();

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toEqual({ ok: false, reason: "refusal_stands" });
  });

  it("writes nothing and leaves the diver blocked as not cleared", async () => {
    const { db, shop, booking, divemaster } = await seatRefusedByAPhysician();
    const before = await db
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.bookingId, booking.id)));

    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(
      await db
        .select()
        .from(waiverRecords)
        .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.bookingId, booking.id))),
    ).toEqual(before);
    expect((await getBookingReadiness(db, shop.id, booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
  });

  it("says the refusal stands when the paper is recorded from the diver's own record", async () => {
    const { db, shop, person, divemaster } = await seatRefusedByAPhysician();

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toEqual({ ok: false, reason: "refusal_stands" });
  });
});
