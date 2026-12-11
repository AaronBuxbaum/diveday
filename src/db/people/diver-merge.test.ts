import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripBuddyTeams } from "@/db/boarding/buddy-teams";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  activityEventsAllAudiences,
  bookings,
  buddyTeamMembers,
  cards,
  gearItems,
  gearReservations,
  interests,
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
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getIncidentExport } from "@/features/safety/incident-export";
import { nowDate } from "@/lib/time/clock";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_MOVED,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import {
  DIVER_HISTORY_TABLES,
  DIVER_MERGE_COUNT_GROUPS,
  getDiverMergePreview,
  listDiverMergeCandidates,
  mergeDiverRecords,
} from "./diver-merge";
import { survivingPersonNames } from "./people";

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
    await db.insert(activityEventsAllAudiences).values({
      shopId: shop.id,
      tripId: trip.id,
      bookingId: booking.id,
      actorPersonId: owner.id,
      subjectPersonId: source.id,
      code: "note_added",
      params: { actor: "Owner", diver: "Source Diver" },
      occurredAt: new Date("2026-08-25T00:00:00.000Z"),
    });
    // The diver's own private word about the day (D40). It is theirs, not the
    // shop's, so it must land on the survivor — and it is the one row here
    // whose live-uniqueness is per *booking*, which is why moving it cannot
    // collide the way a per-person singleton can.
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
      (
        await db
          .select()
          .from(activityEventsAllAudiences)
          .where(eq(activityEventsAllAudiences.bookingId, booking.id))
      )[0]?.subjectPersonId,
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
 * **A seat that is already over does not block a merge**. A
 * cancelled seat, or any seat on a deleted departure, cannot be resolved any
 * further — there is no way to remove a cancelled booking — so refusing on it
 * blocked two records that both once sat on one departure forever: a walk-in
 * entered twice at the counter whose duplicate seat was cancelled is exactly
 * that. Such a seat on the merged-away record stays there, keeping its pointer
 * and the departure log intact; the `(trip_id, person_id)` key never sees two
 * seats under the kept record. Two live seats still refuse, and so does a live
 * seat moving onto a kept record whose own seat is cancelled, because the key
 * has room for one seat per person and the live one must not be left behind.
 */
describe("diver record merge, a seat that is already over", () => {
  async function seatBoth(
    f: Awaited<ReturnType<typeof mergeFixtures>>,
    sourceStatus: "booked" | "cancelled",
    survivorStatus: "booked" | "cancelled",
  ) {
    const [sourceSeat, survivorSeat] = await f.db
      .insert(bookings)
      .values([
        {
          bookedAs: "diver",
          shopId: f.shop.id,
          tripId: f.trip.id,
          personId: f.source.id,
          status: sourceStatus,
        },
        {
          bookedAs: "diver",
          shopId: f.shop.id,
          tripId: f.trip.id,
          personId: f.survivor.id,
          status: survivorStatus,
        },
      ])
      .returning({ id: bookings.id });
    if (!sourceSeat || !survivorSeat) throw new Error("seat insert failed");
    return { sourceSeat, survivorSeat };
  }
  const merge = (f: Awaited<ReturnType<typeof mergeFixtures>>, flip = false) =>
    mergeDiverRecords({
      db: f.db,
      shopId: f.shop.id,
      personId: flip ? f.survivor.id : f.source.id,
      survivorId: flip ? f.source.id : f.survivor.id,
      actorPersonId: f.owner.id,
    });
  const holder = async (f: Awaited<ReturnType<typeof mergeFixtures>>, id: string) =>
    (
      await f.db.select({ personId: bookings.personId }).from(bookings).where(eq(bookings.id, id))
    )[0]?.personId;

  it("merges when the merged-away record's seat is cancelled, and leaves that seat behind", async () => {
    const f = await mergeFixtures();
    const { sourceSeat, survivorSeat } = await seatBoth(f, "cancelled", "booked");
    expect(await merge(f)).toEqual({
      ok: true,
      survivorId: f.survivor.id,
      mergedPersonId: f.source.id,
    });
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    expect(await holder(f, survivorSeat.id)).toBe(f.survivor.id);
  });

  it("merges when both seats are cancelled, and moves neither", async () => {
    const f = await mergeFixtures();
    const { sourceSeat, survivorSeat } = await seatBoth(f, "cancelled", "cancelled");
    expect((await merge(f)).ok).toBe(true);
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    expect(await holder(f, survivorSeat.id)).toBe(f.survivor.id);
  });

  // Fail closed: only the seat's own status says it is over.
  // A departure being deleted does not, whatever `deleteTrip` refuses today.
  it("still refuses two live seats on a deleted departure", async () => {
    const f = await mergeFixtures();
    await seatBoth(f, "booked", "booked");
    await f.db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, f.trip.id));
    expect(await merge(f)).toMatchObject({ ok: false, reason: "booking_conflict" });
  });

  it("leaves a cancelled seat behind on a deleted departure too", async () => {
    const f = await mergeFixtures();
    const { sourceSeat, survivorSeat } = await seatBoth(f, "cancelled", "booked");
    await f.db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, f.trip.id));
    expect((await merge(f)).ok).toBe(true);
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    expect(await holder(f, survivorSeat.id)).toBe(f.survivor.id);
  });

  it("moves what hangs off the seat left behind: its release goes to the kept record", async () => {
    const f = await mergeFixtures();
    const { sourceSeat } = await seatBoth(f, "cancelled", "booked");
    const [template] = await f.db
      .select()
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, f.shop.id))
      .limit(1);
    if (!template) throw new Error("expected a seeded waiver template");
    const signedAt = nowDate();
    const [release] = await f.db
      .insert(waiverRecords)
      .values({
        shopId: f.shop.id,
        personId: f.source.id,
        bookingId: sourceSeat.id,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateBody: template.body,
        status: "completed",
        signedName: "Maya Rivera",
        signatureMethod: "typed",
        consentedAt: signedAt,
        signedAt,
        completedAt: signedAt,
      })
      .returning();
    if (!release) throw new Error("release insert failed");
    await f.db
      .update(waiverRecords)
      .set({
        integrityHash: computeWaiverIntegrityHash(release),
        integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
      })
      .where(eq(waiverRecords.id, release.id));

    expect((await merge(f)).ok).toBe(true);
    const [moved] = await f.db.select().from(waiverRecords).where(eq(waiverRecords.id, release.id));
    // The person's paper follows the person; the booking pointer still names
    // the seat it was signed for, which stayed behind.
    expect(moved?.personId).toBe(f.survivor.id);
    expect(moved?.bookingId).toBe(sourceSeat.id);
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
  });

  it("drops the merged-away record's duplicate departure and anytime interests", async () => {
    const f = await mergeFixtures();
    await seatBoth(f, "cancelled", "booked");
    const interest = (personId: string, scope: "departure" | "anytime") => ({
      ...(scope === "departure" ? { tripId: f.trip.id, partySize: 1 } : {}),
      shopId: f.shop.id,
      scope,
      askedBy: "diver" as const,
      personId,
    });
    const both = (id: string) => [interest(id, "departure"), interest(id, "anytime")];
    await f.db.insert(interests).values([...both(f.source.id), ...both(f.survivor.id)]);
    expect((await merge(f)).ok).toBe(true);
    const rows = await f.db
      .select({ personId: interests.personId, scope: interests.scope })
      .from(interests)
      .where(inArray(interests.personId, [f.source.id, f.survivor.id]));
    expect(rows.sort((a, b) => a.scope.localeCompare(b.scope))).toEqual([
      { personId: f.survivor.id, scope: "anytime" },
      { personId: f.survivor.id, scope: "departure" },
    ]);
  });

  it("leaves the kept record's live seat Ready", async () => {
    const { db, shop } = ctx;
    const seated = await db
      .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
      .from(bookings)
      .innerJoin(personRoles, eq(personRoles.personId, bookings.personId))
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.status, "booked")));
    let kept: (typeof seated)[number] | undefined;
    for (const row of seated) {
      if ((await getBookingReadiness(db, shop.id, row.id))?.status === "ready") {
        kept = row;
        break;
      }
    }
    if (!kept) throw new Error("expected a seeded seat that reads Ready");
    const roles = await db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, kept.personId));
    if (roles.some((row) => row.role !== "diver")) throw new Error("ready seat is not a diver's");

    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    const [duplicate] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Walk-in Twice" })
      .returning();
    if (!owner || !duplicate) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: duplicate.id, role: "diver" });
    await db.insert(bookings).values({
      bookedAs: "diver",
      shopId: shop.id,
      tripId: kept.tripId,
      personId: duplicate.id,
      status: "cancelled",
    });

    const preview = await getDiverMergePreview(db, shop.id, duplicate.id, kept.personId);
    expect(preview?.refusal).toBeNull();
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: duplicate.id,
        survivorId: kept.personId,
        actorPersonId: owner.id,
        acknowledged: preview?.acknowledgement || undefined,
      }),
    ).toMatchObject({ ok: true });
    expect((await getBookingReadiness(db, shop.id, kept.id))?.status).toBe("ready");
  });

  it("shows a seat left behind under the kept record's name, without rewriting it (issue #2333)", async () => {
    const f = await mergeFixtures();
    await f.db
      .update(peopleWithRemoved)
      .set({ fullName: "Maya R." })
      .where(eq(peopleWithRemoved.id, f.source.id));
    const { sourceSeat } = await seatBoth(f, "cancelled", "booked");
    // The seat was counted at the dock before it was cancelled.
    await seedRollCallEvidence(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: sourceSeat.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      occurredAt: nowDate(),
    });
    expect((await merge(f)).ok).toBe(true);

    const log = await getIncidentExport(f.db, f.shop.id, f.trip.id, f.owner.id);
    const names = (log?.timeline ?? []).flatMap((entry) =>
      "subjectName" in entry ? [entry.subjectName] : [],
    );
    expect(names).toContain("Maya Rivera");
    expect(names).not.toContain("Maya R.");
    // Display only: the seat and the merged-away row are untouched.
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    const [kept] = await f.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, f.source.id));
    expect(kept?.fullName).toBe("Maya R.");
  });

  it("keeps a held seat left behind named as booked, never as the kept record (issue #2333)", async () => {
    const f = await mergeFixtures();
    const { sourceSeat, survivorSeat } = await seatBoth(f, "cancelled", "booked");
    await f.db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Marisol Reyes" })
      .where(eq(bookings.id, sourceSeat.id));
    await seedRollCallEvidence(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: sourceSeat.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      occurredAt: nowDate(),
    });
    const pairId = crypto.randomUUID();
    await f.db.insert(buddyTeamMembers).values([
      {
        shopId: f.shop.id,
        tripId: f.trip.id,
        pairId,
        bookingId: sourceSeat.id,
        pairedByPersonId: f.owner.id,
      },
      {
        shopId: f.shop.id,
        tripId: f.trip.id,
        pairId,
        bookingId: survivorSeat.id,
        pairedByPersonId: f.owner.id,
      },
    ]);
    await f.db
      .update(peopleWithRemoved)
      .set({ fullName: "Maya Kept" })
      .where(eq(peopleWithRemoved.id, f.survivor.id));
    expect((await merge(f)).ok).toBe(true);

    const log = await getIncidentExport(f.db, f.shop.id, f.trip.id, f.owner.id);
    const logNames = (log?.timeline ?? []).flatMap((entry) =>
      "subjectName" in entry ? [entry.subjectName] : [],
    );
    expect(logNames).toContain("Marisol Reyes");
    expect(logNames).not.toContain("Maya Kept");

    const teams = await listTripBuddyTeams(f.db, f.shop.id, f.trip.id);
    const held = teams
      .flatMap((team) => team.members)
      .find((member) => member.kind === "diver" && member.bookingId === sourceSeat.id);
    expect(held?.fullName).toBe("Marisol Reyes");
  });

  it("follows a chain of merges to the record that is live now, and only within the shop", async () => {
    const f = await mergeFixtures();
    const [third] = await f.db
      .insert(peopleWithRemoved)
      .values({ shopId: f.shop.id, fullName: "Maya Rivera-Soto" })
      .returning();
    if (!third) throw new Error("third person insert failed");
    await f.db.insert(personRoles).values({ personId: third.id, role: "diver" });
    expect((await merge(f)).ok).toBe(true);
    const second = await mergeDiverRecords({
      db: f.db,
      shopId: f.shop.id,
      personId: f.survivor.id,
      survivorId: third.id,
      actorPersonId: f.owner.id,
    });
    expect(second.ok).toBe(true);
    const names = await survivingPersonNames(f.db, f.shop.id, [f.source.id, third.id]);
    expect(names.get(f.source.id)).toBe("Maya Rivera-Soto");
    // A record nobody merged away is not in the map: its own name stands.
    expect(names.has(third.id)).toBe(false);
  });

  it("never follows a merge pointer into another shop's record (issue #2333)", async () => {
    const f = await mergeFixtures();
    expect((await merge(f)).ok).toBe(true);
    const [otherShop] = await f.db
      .insert(shops)
      .values({ slug: `other-${f.source.id.slice(0, 8)}`, name: "Other Shop", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!otherShop) throw new Error("second shop insert failed");
    const [foreign] = await f.db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Someone Elsewhere" })
      .returning();
    if (!foreign) throw new Error("foreign person insert failed");
    // A corrupt pointer: the merged-away row now names another shop's person.
    await f.db
      .update(peopleWithRemoved)
      .set({ mergedIntoPersonId: foreign.id })
      .where(eq(peopleWithRemoved.id, f.source.id));
    expect((await survivingPersonNames(f.db, f.shop.id, [f.source.id])).has(f.source.id)).toBe(
      false,
    );
    // And asked from the other shop, this shop's row is not there at all.
    expect((await survivingPersonNames(f.db, otherShop.id, [f.source.id])).size).toBe(0);
  });

  it("still moves the merged-away record's other seats to the kept record", async () => {
    const f = await mergeFixtures();
    const { sourceSeat } = await seatBoth(f, "cancelled", "booked");
    const [otherTrip] = await f.db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(eq(tripsWithDeleted.shopId, f.shop.id), sql`${tripsWithDeleted.id} <> ${f.trip.id}`),
      )
      .limit(1);
    if (!otherTrip) throw new Error("merge fixture needs a second trip");
    const [elsewhere] = await f.db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: f.shop.id,
        tripId: otherTrip.id,
        personId: f.source.id,
        status: "cancelled",
      })
      .returning({ id: bookings.id });
    if (!elsewhere) throw new Error("seat insert failed");
    expect((await merge(f)).ok).toBe(true);
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    // Cancelled too, but on a departure the kept record never sat on: it moves.
    expect(await holder(f, elsewhere.id)).toBe(f.survivor.id);
  });

  it("refuses a live seat onto a kept record whose seat is cancelled, and merges the other way", async () => {
    const f = await mergeFixtures();
    const { sourceSeat, survivorSeat } = await seatBoth(f, "booked", "cancelled");
    expect(await merge(f)).toMatchObject({ ok: false, reason: "booking_conflict" });
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    const [untouched] = await f.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, f.source.id));
    expect(untouched?.mergedIntoPersonId).toBeNull();

    // Kept the other way round, the cancelled seat is the one left behind.
    expect((await merge(f, true)).ok).toBe(true);
    expect(await holder(f, sourceSeat.id)).toBe(f.source.id);
    expect(await holder(f, survivorSeat.id)).toBe(f.survivor.id);
    const [merged] = await f.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, f.survivor.id));
    expect(merged?.mergedIntoPersonId).toBe(f.source.id);
  });

  it("still refuses two live seats on one departure, naming it", async () => {
    const f = await mergeFixtures();
    await seatBoth(f, "booked", "booked");
    expect(await merge(f)).toEqual({
      ok: false,
      reason: "booking_conflict",
      conflictTripId: f.trip.id,
    });
    expect(await merge(f)).toMatchObject({ ok: false, reason: "booking_conflict" });
    expect(await merge(f, true)).toMatchObject({ ok: false, reason: "booking_conflict" });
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
      .insert(activityEventsAllAudiences)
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
        subjectPersonId: activityEventsAllAudiences.subjectPersonId,
        actorPersonId: activityEventsAllAudiences.actorPersonId,
      })
      .from(activityEventsAllAudiences)
      .where(eq(activityEventsAllAudiences.id, event.id));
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
        signatureMethod: "typed",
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
