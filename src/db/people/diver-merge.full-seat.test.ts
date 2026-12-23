import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripBuddyTeams } from "@/db/boarding/buddy-teams";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  bookings,
  buddyTeamMembers,
  interests,
  peopleWithRemoved,
  personRoles,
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
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import { getDiverMergePreview, mergeDiverRecords } from "./diver-merge";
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

const ctx = fileScopedShopContext();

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
        signatureMethod: "typed_consent",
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

    const preview = await getDiverMergePreview(db, {
      shopId: shop.id,
      personId: duplicate.id,
      survivorId: kept.personId,
    });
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

    const log = await getIncidentExport(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      generatedByPersonId: f.owner.id,
    });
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

    const log = await getIncidentExport(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      generatedByPersonId: f.owner.id,
    });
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

  it("never answers another shop with this shop's merged record (issue #2333)", async () => {
    const f = await mergeFixtures();
    expect((await merge(f)).ok).toBe(true);
    const [otherShop] = await f.db
      .insert(shops)
      .values({ slug: `other-${f.source.id.slice(0, 8)}`, name: "Other Shop", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!otherShop) throw new Error("second shop insert failed");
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
