import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  activityEvents,
  bookings,
  cards,
  gearItems,
  gearReservations,
  internalNotes,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  recapPulses,
  rentalFitProfiles,
  shops,
  tripsWithDeleted,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_MOVED,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import {
  DIVER_MERGE_COUNT_GROUPS,
  listDiverMergeCandidates,
  mergeDiverRecords,
} from "./diver-merge";
import { DIVER_HISTORY_TABLES } from "./diver-merge-repoint";

async function mergeFixtures() {
  const { db, shop } = ctx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shop.id))
    .limit(1);
  if (!owner || !trip) throw new Error("merge fixture needs the seeded owner and a trip");

  const [source, survivor] = await db
    .insert(peopleWithRemoved)
    .values([
      { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
      { shopId: shop.id, fullName: "Maya Rivera", email: "maya@example.com" },
    ])
    .returning();
  if (!source || !survivor) throw new Error("merge fixture people insert failed");
  await db.insert(personRoles).values([
    { personId: source.id, role: "diver" },
    { personId: survivor.id, role: "diver" },
  ]);
  return { db, shop, owner, trip, source, survivor };
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("diver record merge", () => {
  it("moves a source-only email onto an email-less survivor", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.id, survivor.id));
    await db
      .update(peopleWithRemoved)
      .set({ email: "source@example.com" })
      .where(eq(peopleWithRemoved.id, source.id));

    const result = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    expect(result).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });
    const [mergedSurvivor] = await db
      .select({ email: peopleWithRemoved.email })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(mergedSurvivor?.email).toBe("source@example.com");
  });

  it("surfaces narrow same-name and same-phone candidates, never a name alone", async () => {
    const { db, shop, source, survivor } = await mergeFixtures();
    // One name and nothing else in common: a parent and a namesake child look
    // exactly like this, so the name alone is never offered.
    const nameOnly = await listDiverMergeCandidates(db, shop.id, source.id);
    expect(nameOnly.find((candidate) => candidate.id === survivor.id)).toBeUndefined();

    await db
      .update(peopleWithRemoved)
      .set({ phone: "+1 305 555 0142" })
      .where(eq(peopleWithRemoved.id, survivor.id));
    const candidates = await listDiverMergeCandidates(db, shop.id, source.id);
    expect(candidates.find((candidate) => candidate.id === survivor.id)).toEqual(
      expect.objectContaining({ id: survivor.id, reasons: ["same_phone", "same_name"] }),
    );

    const [phoneMatch] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Jules Other", phone: "+1 305 555 0142" })
      .returning();
    if (!phoneMatch) throw new Error("phone candidate insert failed");
    await db.insert(personRoles).values({ personId: phoneMatch.id, role: "diver" });
    const withPhone = await listDiverMergeCandidates(db, shop.id, source.id);
    expect(withPhone.find((candidate) => candidate.id === phoneMatch.id)?.reasons).toContain(
      "same_phone",
    );
  });

  it("moves diver history atomically and leaves activity subjects on the original id", async () => {
    const { db, shop, owner, trip, source, survivor } = await mergeFixtures();
    await db.insert(cards).values({
      reviewedAt: nowDate(),
      reviewedByPersonId: source.id,
      kind: "level",
      shopId: shop.id,
      personId: source.id,
      agency: "padi",
      level: "open_water",
      identifier: "MAYA-OW-1",
      status: "verified",
    });
    await db.insert(rentalFitProfiles).values({
      shopId: shop.id,
      personId: source.id,
      bcdSize: "M",
    });
    await db.insert(priorVisits).values({
      shopId: shop.id,
      personId: source.id,
      visitedOn: "2025-05-02",
      title: "Reef day",
      dedupeKey: "prior-maya-1",
      importedAt: new Date("2025-05-03T00:00:00.000Z"),
    });
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: source.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("booking fixture insert failed");
    await db.insert(internalNotes).values({
      shopId: shop.id,
      personId: source.id,
      bookingId: booking.id,
      body: "Bring the smaller BCD.",
      createdByPersonId: owner.id,
    });
    await db.insert(activityEvents).values({
      shopId: shop.id,
      tripId: trip.id,
      bookingId: booking.id,
      actorPersonId: owner.id,
      subjectPersonId: source.id,
      code: "note_added",
      params: { actor: "Owner", diver: "Source Diver" },
      occurredAt: new Date("2026-08-25T00:00:00.000Z"),
    });
    await db.insert(recapPulses).values({
      shopId: shop.id,
      bookingId: booking.id,
      tripId: trip.id,
      personId: source.id,
      categories: ["gear"],
      note: "The BCD was loose all day.",
    });

    const result = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });
    expect(result).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });

    expect(
      (
        await db
          .select()
          .from(cards)
          .where(and(eq(cards.kind, "level"), eq(cards.personId, survivor.id)))
      ).map((row) => row.identifier),
    ).toEqual(["MAYA-OW-1"]);
    expect(
      (
        await db.select().from(rentalFitProfiles).where(eq(rentalFitProfiles.personId, survivor.id))
      ).map((row) => row.bcdSize),
    ).toEqual(["M"]);
    expect(
      (await db.select().from(priorVisits).where(eq(priorVisits.personId, survivor.id))).map(
        (row) => row.dedupeKey,
      ),
    ).toEqual(["prior-maya-1"]);
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]?.personId).toBe(
      survivor.id,
    );
    expect(
      (await db.select().from(internalNotes).where(eq(internalNotes.personId, survivor.id))).length,
    ).toBe(1);
    expect(
      (await db.select().from(activityEvents).where(eq(activityEvents.bookingId, booking.id)))[0]
        ?.subjectPersonId,
    ).toBe(source.id);
    expect(
      (await db.select().from(recapPulses).where(eq(recapPulses.personId, survivor.id))).map(
        (row) => row.note,
      ),
    ).toEqual(["The BCD was loose all day."]);

    const [merged] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, source.id));
    expect(merged).toMatchObject({
      deletedAt: expect.any(Date),
      mergedIntoPersonId: survivor.id,
      mergedByPersonId: owner.id,
      mergedAt: expect.any(Date),
    });
  });

  it("refuses a shared trip, anonymized source, and unauthorized actor without moving rows", async () => {
    const { db, shop, owner, trip, source, survivor } = await mergeFixtures();
    await db.insert(bookings).values([
      { bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: source.id },
      { bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: survivor.id },
    ]);
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toMatchObject({ ok: false, reason: "booking_conflict" });

    const [sourceAfterConflict] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, source.id));
    expect(sourceAfterConflict?.mergedIntoPersonId).toBeNull();

    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: new Date("2026-08-25T00:00:00.000Z"), anonymizedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, source.id));
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: false, reason: "anonymized" });
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: source.id,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
  });
});

/**
 * The merge moves history table by table, so a table added tomorrow with a
 * `person_id` is silently forgotten: no error, no failing test, just a row left
 * pointing at a diver the shop just removed. That is how `gear_reservations` was
 * missed. `person-columns.test.ts` holds the registry exhaustive against the live
 * schema; what is left here is what the merge itself derives from it.
 */
describe("what the merge derives from the person-column registry", () => {
  /**
   * The preview's counts are the whole of what moves only if every moved
   * table is counted, once. A table added to the moved list and forgotten here
   * would move rows the staffer was never shown.
   */
  it("counts every moved table in exactly one preview group", () => {
    const grouped: string[] = Object.values(DIVER_MERGE_COUNT_GROUPS).flat();
    expect([...grouped].sort()).toEqual([...DIVER_HISTORY_TABLES].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  /**
   * `activity_events.subject_person_id` has always stayed put, and the case at
   * the top of this file pins it. A desk line in the same table
   * takes the same answer, said out loud here: a trail records who a thing
   * happened to at the time, and the catch-up strip reads it by `trip_id`, so
   * nothing is lost from the survivor's page by leaving it. The actor beside
   * it is attribution and never moves either.
   */
  it("leaves a desk line's subject and actor on the ids that were there", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .orderBy(tripsWithDeleted.id)
      .limit(1);
    if (!trip) throw new Error("expected a seeded trip");
    const [event] = await db
      .insert(activityEvents)
      .values({
        shopId: shop.id,
        tripId: trip.id,
        code: "desk_gear_changed",
        actorPersonId: owner.id,
        subjectPersonId: source.id,
      })
      .returning();
    if (!event) throw new Error("desk line fixture insert failed");

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });

    const [after] = await db
      .select({
        subjectPersonId: activityEvents.subjectPersonId,
        actorPersonId: activityEvents.actorPersonId,
      })
      .from(activityEvents)
      .where(eq(activityEvents.id, event.id));
    expect(after?.subjectPersonId).toBe(source.id);
    expect(after?.actorPersonId).toBe(owner.id);
  });

  it("moves a bookingless counter rental onto the survivor", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const [item] = await db
      .insert(gearItems)
      .values({
        shopId: shop.id,
        kind: "bcd",
        label: "BCD-07",
        size: "M",
      })
      .returning();
    if (!item) throw new Error("gear fixture insert failed");
    const [reservation] = await db
      .insert(gearReservations)
      .values({
        shopId: shop.id,
        gearItemId: item.id,
        personId: source.id,
        reservedFrom: "2026-09-01",
        reservedUntil: "2026-09-02",
      })
      .returning();
    if (!reservation) throw new Error("gear reservation fixture insert failed");

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });

    const [moved] = await db
      .select({ personId: gearReservations.personId })
      .from(gearReservations)
      .where(eq(gearReservations.id, reservation.id));
    expect(moved?.personId).toBe(survivor.id);
  });
});

/**
 * `no_certification_declared_at` and `no_certification_cleared_at` are read as
 * a pair -- declared-and-not-cleared is the diver's standing "I hold no card"
 * stamp -- so merging them column by column could pair a live declaration with
 * the other record's older clear and erase the stamp everywhere at once.
 */
describe("merging the no-certification stamp", () => {
  it("keeps a live declaration rather than pairing it with the other record's clear", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db
      .update(peopleWithRemoved)
      .set({
        noCertificationDeclaredAt: new Date("2026-08-20T00:00:00.000Z"),
        noCertificationClearedAt: null,
        noCertificationClearedByPersonId: null,
      })
      .where(eq(peopleWithRemoved.id, survivor.id));
    await db
      .update(peopleWithRemoved)
      .set({
        noCertificationDeclaredAt: new Date("2026-08-01T00:00:00.000Z"),
        noCertificationClearedAt: new Date("2026-08-05T00:00:00.000Z"),
        noCertificationClearedByPersonId: owner.id,
      })
      .where(eq(peopleWithRemoved.id, source.id));

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });

    const [merged] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(merged?.noCertificationDeclaredAt).toEqual(new Date("2026-08-20T00:00:00.000Z"));
    expect(merged?.noCertificationClearedAt).toBeNull();
    expect(merged?.noCertificationClearedByPersonId).toBeNull();
  });

  it("takes the newer declaration's own clear when that is the source's", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db
      .update(peopleWithRemoved)
      .set({
        noCertificationDeclaredAt: new Date("2026-08-01T00:00:00.000Z"),
        noCertificationClearedAt: null,
      })
      .where(eq(peopleWithRemoved.id, survivor.id));
    await db
      .update(peopleWithRemoved)
      .set({
        noCertificationDeclaredAt: new Date("2026-08-20T00:00:00.000Z"),
        noCertificationClearedAt: new Date("2026-08-22T00:00:00.000Z"),
        noCertificationClearedByPersonId: owner.id,
      })
      .where(eq(peopleWithRemoved.id, source.id));

    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    const [merged] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(merged?.noCertificationDeclaredAt).toEqual(new Date("2026-08-20T00:00:00.000Z"));
    expect(merged?.noCertificationClearedAt).toEqual(new Date("2026-08-22T00:00:00.000Z"));
    expect(merged?.noCertificationClearedByPersonId).toBe(owner.id);
  });
});

/**
 * The one tenant check in a rewrite that repoints twenty-one tables. Every
 * other refusal is about the state of the two rows; this is the one that stops
 * a staffer folding another shop's diver into their own roster, and it had no
 * test.
 */
describe("merge tenant isolation", () => {
  it("refuses a survivor that belongs to another shop", async () => {
    const { db, shop, owner, source } = await mergeFixtures();
    const [otherShop] = await db
      .insert(shops)
      .values({ slug: `other-${source.id.slice(0, 8)}`, name: "Other Shop", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!otherShop) throw new Error("second shop insert failed");
    const [foreign] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Maya Rivera" })
      .returning();
    if (!foreign) throw new Error("foreign person insert failed");
    await db.insert(personRoles).values({ personId: foreign.id, role: "diver" });

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: foreign.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    // Neither row moved.
    const [sourceAfter] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, source.id));
    const [foreignAfter] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, foreign.id));
    expect(sourceAfter?.mergedIntoPersonId).toBeNull();
    expect(foreignAfter?.mergedIntoPersonId).toBeNull();
  });

  it("refuses when the caller names a shop neither person belongs to", async () => {
    const { db, owner, source, survivor } = await mergeFixtures();

    expect(
      await mergeDiverRecords({
        db,
        shopId: crypto.randomUUID(),
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
  });

  /** The candidate list is the door to the merge, and never crosses a shop. */
  it("never offers another shop's diver as a duplicate", async () => {
    const { db, shop, source } = await mergeFixtures();
    const [otherShop] = await db
      .insert(shops)
      .values({ slug: `other2-${source.id.slice(0, 8)}`, name: "Other Shop 2", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!otherShop) throw new Error("second shop insert failed");
    const [foreign] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" })
      .returning();
    if (!foreign) throw new Error("foreign person insert failed");
    await db.insert(personRoles).values({ personId: foreign.id, role: "diver" });

    const candidates = await listDiverMergeCandidates(db, shop.id, source.id);
    expect(candidates.map((candidate) => candidate.id)).not.toContain(foreign.id);
  });
});

/**
 * `rental_fit_profiles` and `last_minute_list_entries` are one row per person
 * by construction. A diver fitted at the counter under each of their two
 * records made the blanket repoint raise 23505, which rolled the whole merge
 * back to `record_conflict` -- so the merge became permanently impossible
 * through the UI, with nothing saying which row to delete to unblock it.
 */
describe("merging a one-row-per-person record", () => {
  it("completes when both records carry a rental fit profile", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db.insert(rentalFitProfiles).values([
      { shopId: shop.id, personId: survivor.id, wetsuitSize: "M" },
      { shopId: shop.id, personId: source.id, wetsuitSize: "L" },
    ]);

    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: true, survivorId: survivor.id, mergedPersonId: source.id });

    // The survivor is the record the shop chose to keep, so its sizes stand.
    const profiles = await db
      .select()
      .from(rentalFitProfiles)
      .where(inArray(rentalFitProfiles.personId, [source.id, survivor.id]));
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.personId).toBe(survivor.id);
    expect(profiles[0]?.wetsuitSize).toBe("M");
  });

  it("moves the source's profile when the survivor has none", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db
      .insert(rentalFitProfiles)
      .values({ shopId: shop.id, personId: source.id, wetsuitSize: "L" });

    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    const profiles = await db
      .select()
      .from(rentalFitProfiles)
      .where(inArray(rentalFitProfiles.personId, [source.id, survivor.id]));
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.personId).toBe(survivor.id);
    expect(profiles[0]?.wetsuitSize).toBe("L");
  });
});

describe("merging a diver's signed releases (issue #2080)", () => {
  /** A release on the source, sealed the way `completeWaiver` seals it — or with a broken seal. */
  async function sealedRelease(
    db: Awaited<ReturnType<typeof mergeFixtures>>["db"],
    shopId: string,
    personId: string,
    seal: "valid" | "broken",
  ) {
    const [template] = await db
      .select()
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, shopId))
      .limit(1);
    if (!template) throw new Error("expected a seeded waiver template");
    const signedAt = nowDate();
    const [row] = await db
      .insert(waiverRecords)
      .values({
        shopId,
        personId,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateBody: template.body,
        status: "completed",
        signedName: "Maya Rivera",
        signatureMethod: "typed_consent",
        consentedAt: signedAt,
        signedAt,
        completedAt: signedAt,
      })
      .returning();
    if (!row) throw new Error("release insert failed");
    const integrityHash = computeWaiverIntegrityHash(
      seal === "valid" ? row : { ...row, signedName: "Somebody Else" },
    );
    await db
      .update(waiverRecords)
      .set({ integrityHash, integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED })
      .where(eq(waiverRecords.id, row.id));
    return row.id;
  }

  it("re-seals a verified release over the survivor, so it never reads as tampered", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const releaseId = await sealedRelease(db, shop.id, source.id, "valid");

    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });
    expect(merged.ok).toBe(true);

    const [moved] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, releaseId));
    if (!moved) throw new Error("release vanished");
    expect(moved.personId).toBe(survivor.id);
    expect(moved.movedFromPersonId).toBe(source.id);
    expect(moved.movedByPersonId).toBe(owner.id);
    expect(moved.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_MOVED);
    expect(verifyWaiverIntegrity(moved)).toBe("valid");
  });

  it("moves a release whose seal already failed without re-sealing it", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const releaseId = await sealedRelease(db, shop.id, source.id, "broken");

    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    const [moved] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, releaseId));
    if (!moved) throw new Error("release vanished");
    expect(moved.personId).toBe(survivor.id);
    expect(moved.integrityVersion).toBe(WAIVER_INTEGRITY_VERSION_SIGNED);
    expect(verifyWaiverIntegrity(moved)).toBe("invalid");
  });

  it("keeps a release valid across a second merge", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const releaseId = await sealedRelease(db, shop.id, source.id, "valid");
    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });
    const [third] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Maya Rivera" })
      .returning();
    if (!third) throw new Error("third record insert failed");
    await db.insert(personRoles).values({ personId: third.id, role: "diver" });

    const again = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: survivor.id,
      survivorId: third.id,
      actorPersonId: owner.id,
    });
    expect(again.ok).toBe(true);
    const [moved] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, releaseId));
    expect(moved?.personId).toBe(third.id);
    expect(moved?.movedFromPersonId).toBe(survivor.id);
    expect(moved && verifyWaiverIntegrity(moved)).toBe("valid");
  });
});

/** A staffer's "18 or older" (H-20261007-held-seat-split-into) is an answer and its author, kept together. */
describe("merging an 18-or-older answer", () => {
  it("takes the source's answer and who gave it when the survivor has none", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    const attestedAt = new Date("2026-10-06T15:00:00.000Z");
    await db
      .update(peopleWithRemoved)
      .set({ adultAttestedAt: attestedAt, adultAttestedByPersonId: owner.id })
      .where(eq(peopleWithRemoved.id, source.id));

    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    const [merged] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(merged?.adultAttestedAt).toEqual(attestedAt);
    expect(merged?.adultAttestedByPersonId).toBe(owner.id);
  });

  it("drops the answer when either record has a date of birth", async () => {
    const { db, shop, owner, source, survivor } = await mergeFixtures();
    await db
      .update(peopleWithRemoved)
      .set({
        adultAttestedAt: new Date("2026-10-06T15:00:00.000Z"),
        adultAttestedByPersonId: owner.id,
      })
      .where(eq(peopleWithRemoved.id, source.id));
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "2011-04-09" })
      .where(eq(peopleWithRemoved.id, survivor.id));

    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });

    const [merged] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(merged?.dateOfBirth).toBe("2011-04-09");
    expect(merged?.adultAttestedAt).toBeNull();
    expect(merged?.adultAttestedByPersonId).toBeNull();
  });
});
