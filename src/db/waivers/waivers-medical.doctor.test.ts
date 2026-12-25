import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved, tripsWithDeleted, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import {
  clearAnswers,
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { getWaiverForToken } from "./waiver-doors";
import { completeWaiver } from "./waivers-completion";
import {
  contactOnFile,
  doctorPageOpen,
  getDoctorReferral,
  recordMedicalEvaluation,
  revealDoctorReferral,
} from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);

/**
 * **What the doctor's page reads off a held release** (H-20261014-physician-form-for-referral
 * and ADR 20261016-doctor-referral-page): the diver's name and whether there are answers to unlock,
 * the answers themselves only for the diver's date of birth, and nothing for a
 * release that is not waiting on one or a departure long over.
 */
describe("getDoctorReferral", () => {
  async function signed(
    medicalAnswers: typeof clearAnswers,
    { dateOfBirth = "1984-03-09" }: { dateOfBirth?: string | null } = {},
  ) {
    const context = await waiverContext();
    const { db, shop, booking, person } = context;
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth })
      .where(eq(peopleWithRemoved.id, person.id));
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
    if (!issued.ok) throw new Error("expected a waiver link");
    await completeWaiver(db, issued.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers,
      now,
    });
    const state = await getWaiverForToken(db, issued.key, now);
    if (state.state !== "completed") throw new Error("expected a completed record");
    return { ...context, record: state.record };
  }

  it("carries the name and a locked answers section, never the date of birth or an answer", async () => {
    const { db, person, record } = await signed(medicalReferralAnswers);
    const referral = await getDoctorReferral(db, record);
    expect(referral).toEqual({
      fullName: person.fullName,
      answers: "locked",
      formSent: false,
      locale: null,
      minor: false,
    });
    expect(JSON.stringify(referral)).not.toContain("1984");
  });

  it("asks for the whole questionnaire when no date of birth is on file to unlock with", async () => {
    const { db, record } = await signed(medicalReferralAnswers, { dateOfBirth: null });
    expect(await getDoctorReferral(db, record)).toMatchObject({ answers: "whole" });
    expect(
      await revealDoctorReferral(db, record, "1984-03-09", await contactOnFile(db, record)),
    ).toBe("whole");
  });

  it("asks for the whole questionnaire on a paper hold, and says unfinished only for an unfinished form", async () => {
    const { db, record } = await signed(medicalReferralAnswers);
    const paper = { ...record, medicalAnswers: null };
    expect(await getDoctorReferral(db, paper)).toMatchObject({ answers: "whole" });
    const partial: Record<string, boolean> = { ...medicalReferralAnswers.responses };
    delete partial.q5;
    const unfinished = {
      ...record,
      medicalAnswers: { ...medicalReferralAnswers, responses: partial },
    };
    expect(await getDoctorReferral(db, unfinished)).toMatchObject({ answers: "unfinished" });
  });

  it("shows the published prompts and the form they came from only for the diver's date of birth", async () => {
    const { db, record } = await signed(medicalReferralAnswers);
    expect(
      await revealDoctorReferral(db, record, "1984-03-10", await contactOnFile(db, record)),
    ).toBe("mismatch");
    expect(
      await revealDoctorReferral(db, record, "not a date", await contactOnFile(db, record)),
    ).toBe("mismatch");
    const shown = await revealDoctorReferral(
      db,
      record,
      "1984-03-09",
      await contactOnFile(db, record),
    );
    if (!shown || typeof shown === "string") throw new Error("expected the answers");
    expect(shown.items).toHaveLength(1);
    expect(shown.items[0]?.ref).toEqual({ kind: "question", number: 3 });
    expect(shown.items[0]?.prompt).toContain("exercise");
    expect(shown.form).toMatchObject({ productNumber: "10346 EN", versionDate: "2026-01-01" });
  });

  it("closes once the departure has ended and its grace has passed", async () => {
    const { db, booking, record } = await signed(medicalReferralAnswers);
    const [trip] = await db
      .select({ endsAt: tripsWithDeleted.endsAt })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, booking.tripId));
    if (!trip) throw new Error("trip missing");
    const duringTrip = new Date(trip.endsAt.getTime() - 60_000);
    const dayAfter = new Date(trip.endsAt.getTime() + 25 * 60 * 60 * 1000);
    expect(await doctorPageOpen(db, record, duringTrip)).toBe(true);
    expect(await doctorPageOpen(db, record, dayAfter)).toBe(false);
    expect(await getDoctorReferral(db, record, dayAfter)).toBeNull();
    expect(
      await revealDoctorReferral(
        db,
        record,
        "1984-03-09",
        await contactOnFile(db, record),
        dayAfter,
      ),
    ).toBeNull();
  });

  it("closes for a canceled seat or a canceled departure", async () => {
    const { db, booking, record } = await signed(medicalReferralAnswers);
    const [trip] = await db
      .select({ endsAt: tripsWithDeleted.endsAt })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, booking.tripId));
    if (!trip) throw new Error("trip missing");
    const at = new Date(trip.endsAt.getTime() - 60_000);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, booking.tripId));
    expect(await doctorPageOpen(db, record, at)).toBe(false);
    await db
      .update(tripsWithDeleted)
      .set({ status: "scheduled", cancelledAt: null })
      .where(eq(tripsWithDeleted.id, booking.tripId));
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    expect(await doctorPageOpen(db, record, at)).toBe(false);
  });

  it("has nothing for a clean release", async () => {
    const { db, record } = await signed(clearAnswers);
    expect(await getDoctorReferral(db, record)).toBeNull();
  });

  it("has nothing once a physician's answer is recorded, either way", async () => {
    const { db, shop, booking, record } = await signed(medicalReferralAnswers);
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    const answered = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: booking.personId,
      recordedByPersonId: staff.person.id,
      evaluatedOn: "2026-07-18",
      physicianName: "Dr. Imani Reyes",
      now: new Date(now.getTime() + 60_000),
    });
    expect(answered).toMatchObject({ ok: true });
    const [after] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, record.id));
    if (!after) throw new Error("record missing");
    expect(await getDoctorReferral(db, after)).toBeNull();
  });

  it("has nothing for a removed diver", async () => {
    const { db, person, record } = await signed(medicalReferralAnswers);
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(eq(peopleWithRemoved.id, person.id));
    expect(await getDoctorReferral(db, record)).toBeNull();
  });

  it("compares no date when there is nothing to unlock (a paper hold)", async () => {
    const { db, record } = await signed(medicalReferralAnswers);
    const paper = { ...record, medicalAnswers: null };
    expect(
      await revealDoctorReferral(db, paper, "1984-03-09", await contactOnFile(db, paper)),
    ).toBe("whole");
    expect(
      await revealDoctorReferral(db, paper, "1990-01-01", await contactOnFile(db, paper)),
    ).toBe("whole");
  });

  it("never locks the answers for the rest of the hold, however many dates were wrong", async () => {
    // A diver who fumbles their birth date, or shares a
    // phone, still needs this page on the day. The per-diver rate limit paces
    // the guesses; nothing on the record ends them.
    const { db, record } = await signed(medicalReferralAnswers);
    const readContact = await contactOnFile(db, record);
    for (let tries = 0; tries < 25; tries++) {
      expect(await revealDoctorReferral(db, record, "1990-01-01", readContact)).toBe("mismatch");
    }
    const shown = await revealDoctorReferral(db, record, "1984-03-09", readContact);
    if (shown === null || typeof shown === "string")
      throw new Error(`expected answers, got ${shown}`);
    expect(shown.items.length).toBeGreaterThan(0);
    expect(await getDoctorReferral(db, record)).toMatchObject({ answers: "locked" });
  });
});
