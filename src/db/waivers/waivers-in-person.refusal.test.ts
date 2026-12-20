import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { peopleWithRemoved, waiverRecords } from "@/db/schema";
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
  it("lets any staffer's paper clear the diver while the physician's refusal stays named", async () => {
    const { db, shop, booking, divemaster } = await seatRefusedByAPhysician();

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });
    const row = (await listTripReadiness(db, shop.id, booking.tripId, later)).find(
      (candidate) => candidate.booking.id === booking.id,
    );
    expect(row?.readiness.blockers).not.toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
    expect(row?.overriddenRefusal).not.toBeNull();
  });

  it("retires the refusal and stores the paper as the seat's one live release", async () => {
    const { db, shop, booking, divemaster } = await seatRefusedByAPhysician();

    await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    const live = await db
      .select()
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          eq(waiverRecords.bookingId, booking.id),
          isNull(waiverRecords.supersededAt),
        ),
      );
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ status: "completed", signatureMethod: "in_person_attested" });
  });

  it("clears the seat when the paper is recorded from the diver's own record", async () => {
    const { db, shop, booking, person, divemaster } = await seatRefusedByAPhysician();

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { personId: person.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });
    const row = (await listTripReadiness(db, shop.id, booking.tripId, later)).find(
      (candidate) => candidate.booking.id === booking.id,
    );
    expect(row?.readiness.blockers).not.toContainEqual(
      expect.objectContaining({ code: "medical_not_cleared" }),
    );
    expect(row?.overriddenRefusal).not.toBeNull();
  });

  it("leaves a seat whose referral no physician has answered as already signed, writing nothing", async () => {
    const { db, shop, booking, person } = await waiverContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
    if (!issued.ok) throw new Error("expected a waiver link");
    await completeWaiver(db, issued.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now,
    });
    const divemaster = (await listStaff(db, shop.id)).find((row) =>
      row.roles.includes("divemaster"),
    )?.person;
    if (!divemaster) throw new Error("demo divemaster missing");
    const seatRecords = () =>
      db.select().from(waiverRecords).where(eq(waiverRecords.bookingId, booking.id));
    const before = await seatRecords();

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toMatchObject({ ok: true, alreadySigned: true });
    expect(await seatRecords()).toEqual(before);
  });

  it("refuses paper it cannot sign for a name too short to sign, and leaves the refusal standing", async () => {
    const { db, shop, booking, person, divemaster } = await seatRefusedByAPhysician();
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "X" })
      .where(eq(peopleWithRemoved.id, person.id));

    const outcome = await recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.id,
      medicalAttested: true,
      now: later,
    });

    expect(outcome).toEqual({ ok: false, reason: "invalid_signature" });
    const refusal = await db
      .select({ supersededAt: waiverRecords.supersededAt })
      .from(waiverRecords)
      .where(
        and(eq(waiverRecords.bookingId, booking.id), eq(waiverRecords.status, "medical_review")),
      );
    expect(refusal).toEqual([{ supersededAt: null }]);
  });
});
