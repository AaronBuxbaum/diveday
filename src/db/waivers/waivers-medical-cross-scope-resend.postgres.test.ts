import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { waiverRecords } from "@/db/schema";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import {
  insertBooking,
  insertPerson,
  insertRoles,
  insertShop,
  insertTrip,
  insertUserAccount,
} from "@/test/rows";
import {
  clearAnswers,
  medicalReferralAnswers,
  recordMedicalEvaluationForShop,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { completeWaiver } from "./waivers-completion";
import { issueWaiverRequest } from "./waivers-requests";
import { recordWaiverTemplate } from "./waivers-templates";

describePostgres("person-scoped waiver issuance against a physician update", () => {
  it("serializes the resend decision with clearing a booking referral", async () => {
    const pg = await postgresTestDb();
    const suffix = randomBytes(4).toString("hex");
    const shop = await insertShop(pg.db, {
      name: `Referral race ${suffix}`,
      slug: `referral-race-${suffix}`,
      timezone: "UTC",
    });
    const person = await insertPerson(pg.db, shop.id, { fullName: "Referred Diver" });
    const owner = await insertPerson(pg.db, shop.id, { fullName: "Shop Owner", roles: [] });
    if (!person || !owner) throw new Error("people insert returned no rows");
    await insertRoles(pg.db, owner.id, "owner");
    await insertUserAccount(pg.db, owner.id, {
      email: `owner-${suffix}@example.test`,
      hashedPassword: "unused",
    });

    const signedAt = new Date("2026-07-18T12:00:00.000Z");
    const startsAt = new Date(signedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    const trip = await insertTrip(pg.db, shop.id, {
      title: "Referral race",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 1,
    });
    const booking = await insertBooking(pg.db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
    });
    await recordWaiverTemplate(pg.db, {
      shopId: shop.id,
      title: "Release",
      body: "I understand diving carries risk and release the shop as the law allows.",
    });

    const first = await issueWaiverRequest(pg.db, {
      shopId: shop.id,
      personId: person.id,
      now: signedAt,
    });
    if (!first.ok) throw new Error("expected an initial person-scoped link");
    await completeWaiver(pg.db, first.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      now: signedAt,
    });

    const referralAt = new Date(signedAt.getTime() + 60_000);
    const referral = await issueWaiverRequest(pg.db, {
      shopId: shop.id,
      bookingId: booking.id,
      now: referralAt,
    });
    if (!referral.ok) throw new Error("expected a booking-scoped link");
    await completeWaiver(pg.db, referral.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: referralAt,
    });

    // Both person-scoped issuance and physician evaluation lock this referral.
    // Holding it makes Postgres observe both contenders parked on the same row.
    const gate = await holdRowLock(
      pg,
      sql`select id from waiver_records where id = ${referral.recordId} for update`,
    );
    const issueAt = new Date(referralAt.getTime() + 60_000);
    const issue = issueWaiverRequest(pg.connect(), {
      shopId: shop.id,
      personId: person.id,
      now: issueAt,
    });
    const evaluationAt = new Date(issueAt.getTime() + 60_000);
    let evaluation: Promise<Awaited<ReturnType<typeof recordMedicalEvaluationForShop>>> | undefined;
    try {
      await waitForLockWaiters(pg.db, 1);
      evaluation = recordMedicalEvaluationForShop(pg.connect(), {
        outcome: "cleared",
        shopId: shop.id,
        personId: person.id,
        recordedByPersonId: owner.id,
        evaluatedOn: "2026-07-18",
        physicianName: "Dr. Imani Reyes",
        now: evaluationAt,
      });
      await waitForLockWaiters(pg.db, 2);
    } finally {
      await gate.release();
    }

    if (!evaluation) throw new Error("physician evaluation was not started");
    const [issued, cleared] = await Promise.all([issue, evaluation]);
    expect(cleared).toMatchObject({ ok: true });
    expect(issued.ok || issued.reason === "already_completed").toBe(true);
    const [held] = await pg.db
      .select({ medicalClearedAt: waiverRecords.medicalClearedAt })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, referral.recordId));
    expect(held?.medicalClearedAt).not.toBeNull();
  });
});
