import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import {
  claudeCallContent,
  claudeCallContentErasures,
  claudeUsage,
  peopleWithRemoved,
  personRoles,
  shops,
  waiverRecords,
} from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { refileWaiverRecords } from "@/db/waivers/waiver-refile";
import {
  completeWaiver,
  getSignedWaiverForDiver,
  issueWaiverRequest,
  recordWaiverDraft,
} from "@/db/waivers/waivers";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import {
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_ERASED,
  WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED,
  WAIVER_INTEGRITY_VERSION_MOVED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import {
  draftsOf,
  medicalReferralAnswers,
  recordMedicalEvaluationForShop,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { anonymizeDiver } from "./anonymize";
import { eraseGuardianEmail, listGuardianEmails } from "./guardian-erasure";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/**
 * **A guardian's address, erased on its own** (H-20261007-guardian-email-erasure). The
 * guardian is a third party who co-signed a minor's release; they may ask for
 * their address to go without the child's record going with it, and the
 * release has to go on verifying — as redacted, never as tampered.
 */

const now = new Date("2026-07-18T12:00:00.000Z");
const MINOR_DOB = "2014-05-01";
const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);

afterEach(() => {
  vi.unstubAllEnvs();
});

async function staffWithRole(db: AppDb, shopId: string, role: "owner" | "instructor") {
  const [row] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, role)))
    .limit(1);
  if (!row) throw new Error(`expected a seeded ${role}`);
  return row.id;
}

async function fixtures() {
  vi.stubEnv("WAIVER_INTEGRITY_SECRET", "test-secret");
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((row) => row.title === "Two-Tank Reef — Molasses & French");
  if (!trip) throw new Error("demo trip missing");
  const roster = await getTripRoster(db, shop.id, trip.id);
  if (roster.length < 2) throw new Error("expected two seats on the demo trip");
  return {
    db,
    shop,
    roster,
    owner: await staffWithRole(db, shop.id, "owner"),
    instructor: await staffWithRole(db, shop.id, "instructor"),
  };
}

/** A minor's release on this seat, co-signed by `email` and sealed v1. */
async function coSignedRelease(
  db: AppDb,
  shopId: string,
  seat: { booking: { id: string }; person: { id: string; fullName: string } },
  email: string,
  medicalAnswers: typeof clearAnswers = clearAnswers,
) {
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: MINOR_DOB })
    .where(eq(peopleWithRemoved.id, seat.person.id));
  const issued = await issueWaiverRequest(db, { shopId, bookingId: seat.booking.id, now });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  const completed = await completeWaiver(db, issued.key, {
    signerName: seat.person.fullName,
    agreed: true,
    medicalAnswers,
    guardian: { name: "Jonas Fischer", relationship: "parent", email, agreed: true },
    now,
  });
  if (!completed.ok) throw new Error("completion failed");
  return issued.recordId;
}

async function readRecord(db: AppDb, id: string) {
  const [row] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, id));
  if (!row) throw new Error("record missing");
  return row;
}

describe("eraseGuardianEmail", () => {
  it("lists each mailbox once across refiled releases, ignoring blank addresses", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const id = await coSignedRelease(db, shop.id, first, "Jonas@Example.com");
    await coSignedRelease(db, shop.id, second, "jonas@example.com");
    await db.transaction((tx) =>
      refileWaiverRecords(tx, {
        shopId: shop.id,
        fromPersonId: first.person.id,
        toPersonId: second.person.id,
        actorPersonId: owner,
        now,
      }),
    );
    const emails = await listGuardianEmails(db, shop.id, second.person.id);
    expect(emails).toHaveLength(1);
    expect(emails[0]?.toLowerCase()).toBe("jonas@example.com");
    await db.update(waiverRecords).set({ guardianEmail: "   " }).where(eq(waiverRecords.id, id));
    expect(await listGuardianEmails(db, shop.id, second.person.id)).toEqual(["jonas@example.com"]);
  });

  it("erases an address after a refile and preserves a valid redacted seal", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const id = await coSignedRelease(db, shop.id, first, "jonas@example.com");
    await db.transaction((tx) =>
      refileWaiverRecords(tx, {
        shopId: shop.id,
        fromPersonId: first.person.id,
        toPersonId: second.person.id,
        actorPersonId: owner,
        now,
      }),
    );
    expect((await readRecord(db, id)).integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_MOVED);
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: second.person.id,
        email: "jonas@example.com",
        actorPersonId: owner,
        now,
      }),
    ).toEqual({ ok: true, erased: 1 });
    const after = await readRecord(db, id);
    expect(after.guardianEmail).toBeNull();
    expect(after.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED);
    expect(verifyWaiverIntegrity(after)).toBe("valid");
  });

  it("erases an unsealed address without minting a seal", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    await db
      .update(waiverRecords)
      .set({ integrityHash: null, integrityVersion: null })
      .where(eq(waiverRecords.id, id));
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: seat.person.id,
        email: "jonas@example.com",
        actorPersonId: owner,
        now,
      }),
    ).toEqual({ ok: true, erased: 1 });
    expect(await readRecord(db, id)).toMatchObject({
      guardianEmail: null,
      integrityHash: null,
      integrityVersion: null,
    });
  });

  it("takes the address off and leaves a release that verifies as redacted", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    const before = await readRecord(db, id);
    expect(verifyWaiverIntegrity(before)).toBe("valid");

    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: seat.person.id,
        email: " Jonas@Example.com",
        actorPersonId: owner,
        now,
      }),
    ).toEqual({ ok: true, erased: 1 });

    const after = await readRecord(db, id);
    expect(after.guardianEmail).toBeNull();
    expect(after.guardianEmailErasedAt?.toISOString()).toBe(now.toISOString());
    expect(after.guardianEmailErasedByPersonId).toBe(owner);
    expect(after.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED);
    expect(verifyWaiverIntegrity(after)).toBe("valid");
    expect(after.guardianEmailErasedAt).not.toBeNull();
    // Everything that was not the guardian's address is exactly as signed.
    expect(after).toMatchObject({
      signedName: before.signedName,
      medicalAnswers: before.medicalAnswers,
      guardianName: "Jonas Fischer",
      guardianRelationship: "parent",
      guardianSignedAt: before.guardianSignedAt,
    });
    expect(await listGuardianEmails(db, shop.id, seat.person.id)).toEqual([]);
    // The staff view of the release carries the note, beside a seal that holds.
    const view = await getSignedWaiverForDiver(db, {
      shopId: shop.id,
      personId: seat.person.id,
      recordId: id,
      readsMedicalAnswers: false,
    });
    expect(view?.integrity).toBe("valid");
    expect(view?.guardianEmailErasedAt?.toISOString()).toBe(now.toISOString());
  });

  it("forgets what the shop's Claude calls said, and stamps the erasure for calls in flight", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    const [usage] = await db
      .insert(claudeUsage)
      .values({
        shopId: shop.id,
        feature: "inbox_draft",
        model: "claude-sonnet-5-5",
        outcome: "ok",
      })
      .returning({ id: claudeUsage.id });
    if (!usage) throw new Error("insert failed");
    await db.insert(claudeCallContent).values({
      usageId: usage.id,
      shopId: shop.id,
      systemText: "Draft.",
      contentText: "From jonas@example.com: is my daughter booked?",
    });

    await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: seat.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
      now,
    });

    expect(
      await db.select().from(claudeCallContent).where(eq(claudeCallContent.shopId, shop.id)),
    ).toEqual([]);
    expect(
      await db
        .select({ erasedAt: claudeCallContentErasures.erasedAt })
        .from(claudeCallContentErasures)
        .where(eq(claudeCallContentErasures.shopId, shop.id)),
    ).toEqual([{ erasedAt: now }]);
  });

  it("finds and erases an address a guardian typed into a draft and never submitted", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: MINOR_DOB })
      .where(eq(peopleWithRemoved.id, seat.person.id));
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: seat.booking.id,
      now,
    });
    if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
    await recordWaiverDraft(db, issued.key, {
      acknowledged: false,
      medicalAnswers: clearAnswers,
      guardian: {
        name: "Jonas Fischer",
        relationship: "parent",
        email: " Jonas@Example.com ",
        acknowledged: false,
      },
      now,
    });
    expect(await listGuardianEmails(db, shop.id, seat.person.id)).toEqual(["Jonas@Example.com"]);

    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: seat.person.id,
        email: "jonas@example.com",
        actorPersonId: owner,
        now,
      }),
    ).toEqual({ ok: true, erased: 1 });
    const after = await readRecord(db, issued.recordId);
    const [draft] = await draftsOf(db, issued.recordId);
    expect(draft?.guardian).toMatchObject({ name: "Jonas Fischer", email: null });
    // No stamp on a draft: the guardian may still finish it and give an address.
    expect(after.guardianEmailErasedAt).toBeNull();
    expect(await listGuardianEmails(db, shop.id, seat.person.id)).toEqual([]);
  });

  it("answers for the guardian across every child they co-signed for at this shop", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const one = await coSignedRelease(db, shop.id, first, "jonas@example.com");
    const two = await coSignedRelease(db, shop.id, second, "jonas@example.com");
    const result = await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: first.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
      now,
    });
    expect(result).toEqual({ ok: true, erased: 2 });
    for (const id of [one, two]) {
      const row = await readRecord(db, id);
      expect(row.guardianEmail).toBeNull();
      expect(verifyWaiverIntegrity(row)).toBe("valid");
    }
  });

  it("refuses a staffer without the erasure permission and writes nothing", async () => {
    const { db, shop, roster, instructor } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: seat.person.id,
        email: "jonas@example.com",
        actorPersonId: instructor,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
    expect((await readRecord(db, id)).guardianEmail).toBe("jonas@example.com");
  });

  it("refuses an address that is not on this diver's releases", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const id = await coSignedRelease(db, shop.id, second, "jonas@example.com");
    // Named through a child whose release does not carry it.
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: first.person.id,
        email: "jonas@example.com",
        actorPersonId: owner,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: second.person.id,
        email: "   ",
        actorPersonId: owner,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect((await readRecord(db, id)).guardianEmail).toBe("jonas@example.com");
  });

  it("cannot reach another shop's releases, whatever person id or address it is handed", async () => {
    const { db, shop, roster } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Reef", slug: "guardian-erasure-other", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("shop insert failed");
    const [otherOwner] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: other.id, fullName: "Other Owner", email: "owner@other.example" })
      .returning();
    if (!otherOwner) throw new Error("person insert failed");
    await db.insert(personRoles).values({ personId: otherOwner.id, role: "owner" });

    expect(
      await eraseGuardianEmail(db, {
        shopId: other.id,
        personId: seat.person.id,
        email: "jonas@example.com",
        actorPersonId: otherOwner.id,
      }),
    ).toMatchObject({ ok: false });
    // Nor by claiming the first shop while acting as the other shop's owner.
    expect(
      await eraseGuardianEmail(db, {
        shopId: shop.id,
        personId: seat.person.id,
        email: "jonas@example.com",
        actorPersonId: otherOwner.id,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
    const row = await readRecord(db, id);
    expect(row.guardianEmail).toBe("jonas@example.com");
    expect(verifyWaiverIntegrity(row)).toBe("valid");
  });

  it("never launders a release whose seal already failed", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    await db.update(waiverRecords).set({ templateBody: "edited" }).where(eq(waiverRecords.id, id));
    await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: seat.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
    });
    const row = await readRecord(db, id);
    expect(row.guardianEmail).toBeNull();
    expect(row.integrityVersion).toBe(1);
    expect(verifyWaiverIntegrity(row)).toBe("invalid");
  });

  it("refuses to put an erased address back", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [seat] = roster;
    if (!seat) throw new Error("seat missing");
    const id = await coSignedRelease(db, shop.id, seat, "jonas@example.com");
    await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: seat.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
    });
    await expect(
      db
        .update(waiverRecords)
        .set({ guardianEmail: "jonas@example.com" })
        .where(eq(waiverRecords.id, id)),
    ).rejects.toThrow();
  });

  it("keeps the redaction through a refile, and erasing the diver still seals as erased", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const id = await coSignedRelease(db, shop.id, first, "jonas@example.com");
    await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: first.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
    });

    await db.transaction((tx) =>
      refileWaiverRecords(tx, {
        shopId: shop.id,
        fromPersonId: first.person.id,
        toPersonId: second.person.id,
        actorPersonId: owner,
        now,
      }),
    );
    const moved = await readRecord(db, id);
    expect(moved.personId).toBe(second.person.id);
    expect(moved.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED);
    expect(verifyWaiverIntegrity(moved)).toBe("valid");

    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(eq(peopleWithRemoved.id, second.person.id));
    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: second.person.id,
      actorPersonId: owner,
    });
    expect(erased.ok).toBe(true);
    const after = await readRecord(db, id);
    expect(after.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_ERASED);
    expect(verifyWaiverIntegrity(after)).toBe("valid");
  });

  // Every act that re-seals the signature must leave the physician's answer
  // exactly as the desk recorded it.
  it("keeps a physician's clearance through a redaction, a refile and an erasure", async () => {
    const { db, shop, roster, owner } = await fixtures();
    const [first, second] = roster;
    if (!first || !second) throw new Error("seats missing");
    const id = await coSignedRelease(
      db,
      shop.id,
      first,
      "jonas@example.com",
      medicalReferralAnswers,
    );
    expect((await readRecord(db, id)).status).toBe("medical_review");
    const cleared = await recordMedicalEvaluationForShop(db, {
      outcome: "cleared",
      shopId: shop.id,
      personId: first.person.id,
      recordedByPersonId: owner,
      evaluatedOn: calendarDateInTimezone(nowDate(), shop.timezone),
      physicianName: "Dr. Imani Reyes",
    });
    expect(cleared).toMatchObject({ ok: true, alreadyRecorded: false });
    const answered = await readRecord(db, id);
    expect(answered.medicalClearedAt).not.toBeNull();
    expect(verifyWaiverIntegrity(answered)).toBe("valid");
    const answer = {
      medicalClearedAt: answered.medicalClearedAt,
      medicalClearedByPersonId: answered.medicalClearedByPersonId,
      medicalClearanceEvaluatedOn: answered.medicalClearanceEvaluatedOn,
      medicalClearancePhysicianName: answered.medicalClearancePhysicianName,
    };

    await eraseGuardianEmail(db, {
      shopId: shop.id,
      personId: first.person.id,
      email: "jonas@example.com",
      actorPersonId: owner,
    });
    const redacted = await readRecord(db, id);
    expect(redacted.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED);
    expect(redacted).toMatchObject(answer);
    expect(verifyWaiverIntegrity(redacted)).toBe("valid");
    expect(redacted.integrityValid).toBe(true);

    await db.transaction((tx) =>
      refileWaiverRecords(tx, {
        shopId: shop.id,
        fromPersonId: first.person.id,
        toPersonId: second.person.id,
        actorPersonId: owner,
        now,
      }),
    );
    const moved = await readRecord(db, id);
    expect(moved.personId).toBe(second.person.id);
    expect(moved).toMatchObject(answer);
    expect(verifyWaiverIntegrity(moved)).toBe("valid");
    expect(moved.integrityValid).toBe(true);

    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(eq(peopleWithRemoved.id, second.person.id));
    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: second.person.id,
      actorPersonId: owner,
    });
    expect(erased.ok).toBe(true);
    const after = await readRecord(db, id);
    expect(after.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_ERASED);
    expect(after).toMatchObject(answer);
    expect(verifyWaiverIntegrity(after)).toBe("valid");
    expect(after.integrityValid).toBe(true);
  });
});
