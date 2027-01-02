import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { subscribeManifestEvents } from "@/db/boarding/manifest-events";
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

describe("paper at the desk that writes nothing", () => {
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

it("tells the boat's open manifest to re-read once a paper waiver is signed, and not for a repeat", async () => {
  const { db, shop, trip, booking } = await waiverContext();
  const divemaster = (await listStaff(db, shop.id)).find((row) => row.roles.includes("divemaster"));
  if (!divemaster) throw new Error("demo divemaster missing");
  const reread = vi.fn();
  const stop = subscribeManifestEvents(shop.id, trip.id, reread);
  const sign = (at: Date) =>
    recordInPersonWaiver(db, {
      shopId: shop.id,
      subject: { bookingId: booking.id },
      recordedByPersonId: divemaster.person.id,
      medicalAttested: true,
      now: at,
    });
  try {
    expect(await sign(now)).toMatchObject({ ok: true, alreadySigned: false });
    expect(reread).toHaveBeenCalledTimes(1);
    expect(await sign(later)).toMatchObject({ ok: true, alreadySigned: true });
    expect(reread).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});
