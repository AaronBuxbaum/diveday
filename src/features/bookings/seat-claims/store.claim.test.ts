import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  issueBookingCapability,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookings,
  courses,
  peopleWithRemoved,
  personRoles,
  tripRequirements,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { createTrip, listStaff, setTripCrew } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest } from "@/db/waivers/waivers";
import { createDiver } from "@/features/people/divers/store";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { diverSignatureFields } from "@/test/waiver-signature";
import { claimPartySeat, getClaimPageData, issuePartySeatClaims } from "./store";

const ctx = fileScopedShopContext();

async function seededContext() {
  const { db, shop } = ctx;
  const tripRows = await upcomingTripsWithCounts(db, shop.id);
  const open = tripRows.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded trip missing");
  return { db, shop, open };
}

/** A party of three: the organizer plus two seats typed by the organizer. */
async function bookParty(db: AppDb, shopId: string, tripId: string) {
  const outcome = await createBookingParty(db, [
    {
      actor: "public",
      shopId,
      tripId,
      fullName: "Orla Organizer",
      email: "orla@example.com",
      phone: "+1-305-555-0100",
    },
    { actor: "public", shopId, tripId, fullName: "Milo Member" },
    { actor: "public", shopId, tripId, fullName: "Pia Member" },
  ]);
  if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
  const [lead, memberOne, memberTwo] = outcome.bookings;
  if (!lead || !memberOne || !memberTwo) throw new Error("party booking incomplete");
  return { lead, memberOne, memberTwo };
}

/** Mints one claim link for the given member seat, as the organizer surfaces do. */
async function claimTokenFor(db: AppDb, shopId: string, leadBookingId: string, bookingId: string) {
  const seats = await issuePartySeatClaims(db, { shopId, leadBookingId });
  const seat = seats.find((entry) => entry.bookingId === bookingId);
  if (!seat?.claim) throw new Error("expected a claim link for the member seat");
  return seat.claim.token;
}

async function demandOf(db: AppDb, shopId: string, tripId: string, level: CertificationLevel) {
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: level, requiredSpecialties: [], requiresNitrox: false })
    .where(and(eq(tripRequirements.tripId, tripId), eq(tripRequirements.shopId, shopId)));
}

describe("claimPartySeat", () => {
  it("re-points the seat to the claimant's own identity and starts their own paperwork", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const placeholderPersonId = memberOne.personId;
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    // The page read works before the claim...
    const pageData = await getClaimPageData(db, token);
    expect(pageData).toMatchObject({ seatName: "Milo Member", shopSlug: "blue-mantis" });

    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Milo Actual",
      email: "milo@example.com",
      phone: "+1-305-555-0142",
    });
    expect(outcome).toMatchObject({ ok: true, personName: "Milo Actual" });
    if (!outcome.ok) throw new Error("unreachable");

    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId === outcome.personId && row.offlineAssignmentGeneration !== 0).toBe(true);
    expect(row?.personId).not.toBe(placeholderPersonId);
    expect(row?.claimedAt).not.toBeNull();
    expect(row?.identityUnconfirmedAt).toBeNull();

    // A fresh person with the diver role and the claimant's own contact.
    const [claimant] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, outcome.personId));
    expect(claimant).toMatchObject({
      fullName: "Milo Actual",
      email: "milo@example.com",
      // Stored E.164, not as the claimant typed it (src/db/people/person-phone.ts).
      phone: "+13055550142",
    });
    const roles = await db
      .select()
      .from(personRoles)
      .where(eq(personRoles.personId, outcome.personId));
    expect(roles.map((r) => r.role)).toContain("diver");

    // The organizer's panel now shows the seat claimed, with no link to share.
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    const seat = seats.find((entry) => entry.bookingId === memberOne.bookingId);
    expect(seat).toMatchObject({ claimed: true, claim: null, seatName: "Milo Actual" });

    // Their own waiver flow started: a pending waiver record for the claimant.
    const waivers = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, memberOne.bookingId));
    expect(
      waivers.some((record) => record.personId === outcome.personId && !record.supersededAt),
    ).toBe(true);
  });

  it("reuses an existing person by email, and gives a different name on that address its own record", async () => {
    const { db, shop, open } = await seededContext();
    const existing = await createDiver(db, {
      shopId: shop.id,
      fullName: "Sasha Reyes",
      email: "sasha@example.com",
    });
    if (!existing) throw new Error("diver setup failed");
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);

    // Matching name: clean reuse.
    const tokenOne = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const matched = await claimPartySeat(db, {
      token: tokenOne,
      fullName: "Sasha Reyes",
      email: "sasha@example.com",
    });
    expect(matched).toMatchObject({ ok: true, personId: existing.id });

    // Another name on a second diver's address (a shared inbox): the claimant
    // gets a record of their own, holding no address, and nothing is held.
    const second = await createDiver(db, {
      shopId: shop.id,
      fullName: "Tomás Vega",
      email: "tomas@example.com",
    });
    if (!second) throw new Error("diver setup failed");
    const tokenTwo = await claimTokenFor(db, shop.id, lead.bookingId, memberTwo.bookingId);
    const other = await claimPartySeat(db, {
      token: tokenTwo,
      fullName: "Somebody Else",
      email: "tomas@example.com",
      phone: "+1-305-555-0177",
    });
    if (!other.ok || other.personId === second.id) throw new Error("claim not its own record");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, memberTwo.bookingId));
    expect(row).toMatchObject({ personId: other.personId, deliveryEmail: "tomas@example.com" });
    const [own] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, other.personId));
    expect(own).toMatchObject({ fullName: "Somebody Else", email: null });
    // Nothing is written onto the record that holds the address.
    const [tomas] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, second.id));
    expect(tomas?.phone).toBeNull();
  });

  it("stores the claimant's number onto the matched record in E.164", async () => {
    const { db, shop, open } = await seededContext();
    const existing = await createDiver(db, {
      shopId: shop.id,
      fullName: "Sasha Reyes",
      email: "sasha@example.com",
    });
    if (!existing) throw new Error("diver setup failed");
    expect(existing.phone).toBeNull();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);

    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const matched = await claimPartySeat(db, {
      token,
      fullName: "Sasha Reyes",
      email: "sasha@example.com",
      phone: "305-555-0142",
    });
    expect(matched).toMatchObject({ ok: true, personId: existing.id });

    // Not the bare national number the claimant typed. A public form is exactly
    // where an unnormalised row comes from, and a bare row's meaning follows
    // the shop's address field rather than the row (src/db/people/person-phone.ts).
    const [sasha] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, existing.id));
    expect(sasha?.phone).toBe("+13055550142");
  });

  it("refuses a second claim of the same seat and leaves the first untouched", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    // Two live links for the same seat — a reloaded organizer panel.
    const tokenOne = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const tokenTwo = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    const first = await claimPartySeat(db, {
      token: tokenOne,
      fullName: "Milo Actual",
      email: "milo@example.com",
    });
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) throw new Error("unreachable");

    // The sibling link died with the claim — and so did the used one.
    for (const token of [tokenOne, tokenTwo]) {
      expect(await getClaimPageData(db, token)).toBeNull();
      expect(
        await claimPartySeat(db, { token, fullName: "Second Comer", email: "second@example.com" }),
      ).toEqual({ ok: false, reason: "invalid" });
    }
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId).toBe(first.personId);
  });

  it("refuses a claim after the trip has departed", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(nowMs() - 2 * 60 * 60 * 1000),
        endsAt: new Date(nowMs() - 60 * 60 * 1000),
      })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await getClaimPageData(db, token)).toBeNull();
    expect(
      await claimPartySeat(db, { token, fullName: "Milo Actual", email: "milo@example.com" }),
    ).toEqual({ ok: false, reason: "invalid" });
    // The seat rides under the organizer's party exactly as before.
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId).toBe(memberOne.personId);
    expect(row?.claimedAt).toBeNull();
  });

  it("fails closed on a canceled booking", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await cancelBooking(db, shop.id, memberOne.bookingId);

    expect(await getClaimPageData(db, token)).toBeNull();
    expect(
      await claimPartySeat(db, { token, fullName: "Milo Actual", email: "milo@example.com" }),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses a claimant who already holds their own seat on the trip", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    // The organizer themselves — one person, one seat.
    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Orla Organizer",
      email: "orla@example.com",
    });
    expect(outcome).toMatchObject({ ok: false, reason: "already_booked" });
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId).toBe(memberOne.personId);
    expect(row?.claimedAt).toBeNull();
  });

  it("re-runs the trip's own admission gate on the claimant's evidence", async () => {
    const { db, shop, open } = await seededContext();
    // A trip the party could book (no evidence, admitted) that a *carded*
    // claimant below the bar must not claim into.
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    await demandOf(db, shop.id, open.id, "advanced_open_water");
    const carded = await createDiver(db, {
      shopId: shop.id,
      fullName: "Cass Marlin",
      email: "cass@example.com",
    });
    if (!carded) throw new Error("diver setup failed");
    await insertCard(
      db,
      { shopId: shop.id, personId: carded.id },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: carded.id,
        kind: "level",
        agency: "padi",
        level: "open_water",
        identifier: "C-claim-1",
        status: "verified",
      },
    );

    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Cass Marlin",
      email: "cass@example.com",
    });
    expect(outcome).toMatchObject({
      ok: false,
      reason: "trip_prerequisite",
      refusal: [{ params: { requiredLevel: "advanced_open_water", heldLevel: "open_water" } }],
    });
    // Refused claim leaves the seat exactly as it was.
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId).toBe(memberOne.personId);
  });

  it("answers a carded claimant below the bar the same way whether or not they hold a seat here (issue #2288)", async () => {
    // Adversarial: the link's holder types someone else's email. A refusal
    // only a passenger can earn would confirm that person is on the manifest,
    // so the trip's own gate answers first, for passenger and stranger alike.
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    await demandOf(db, shop.id, open.id, "advanced_open_water");
    await insertCard(
      db,
      { shopId: shop.id, personId: lead.personId },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: lead.personId,
        kind: "level",
        agency: "padi",
        level: "open_water",
        identifier: "C-claim-oracle",
        status: "verified",
      },
    );
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    // The organizer holds a seat on this trip and an Open Water card.
    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Orla Organizer",
      email: "orla@example.com",
    });
    expect(outcome).toMatchObject({ ok: false, reason: "trip_prerequisite" });
  });

  it("asks a rider's seat for no card: a claimant with a lower card on file still claims it", async () => {
    // Regression: the claim re-ran the trip's
    // card gate as if every seat were a diver's, so a rider holding an Open
    // Water card was refused an Advanced trip she was never going to dive.
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    await db
      .update(bookings)
      .set({ participantType: "rider", bookedAs: "rider" })
      .where(eq(bookings.id, memberOne.bookingId));
    await demandOf(db, shop.id, open.id, "advanced_open_water");
    const carded = await createDiver(db, {
      shopId: shop.id,
      fullName: "Rita Deck",
      email: "rita@example.com",
    });
    if (!carded) throw new Error("diver setup failed");
    await insertCard(
      db,
      { shopId: shop.id, personId: carded.id },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: carded.id,
        kind: "level",
        agency: "padi",
        level: "open_water",
        identifier: "C-claim-rider",
        status: "verified",
      },
    );

    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Rita Deck",
      email: "rita@example.com",
    });
    expect(outcome).toMatchObject({ ok: true });
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    expect(row?.personId).toBe(carded.id);
    expect(row?.participantType).toBe("rider");
  });

  it("holds a course session's fail-closed card gate against an uncarded claimant", async () => {
    const { db, shop } = await seededContext();
    // A card-gated course session with an instructor, exactly as the booking
    // path requires (mirrors bookings.test.ts's AOW admission setup).
    const [course] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "Advanced Open Water — claim gate test",
        slug: "aow-claim-gate-test",
        agency: "padi",
        minimumCertificationLevel: "open_water",
      })
      .returning();
    if (!course) throw new Error("course setup failed");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");
    const startsAt = new Date(nowMs() + 200 * 24 * 60 * 60 * 1000);
    const session = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: "AOW session — claim gate test",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 5 * 60 * 60 * 1000),
      capacity: 6,
      plannedDives: 2,
    });
    if (!session) throw new Error("course session setup failed");
    if (!(await setTripCrew(db, shop.id, session.id, [instructor.person.id]))) {
      throw new Error("instructor assignment failed");
    }

    // Two carded students the organizer enrols by email — the only way a
    // party seat can exist on a card-gated session at all.
    const organizer = await createDiver(db, {
      shopId: shop.id,
      fullName: "Orla Organizer",
      email: "orla-course@example.com",
    });
    const student = await createDiver(db, {
      shopId: shop.id,
      fullName: "Stud Ent",
      email: "student-course@example.com",
    });
    if (!organizer || !student) throw new Error("diver setup failed");
    for (const person of [organizer, student]) {
      await insertCard(
        db,
        { shopId: shop.id, personId: person.id },
        {
          reviewedAt: nowDate(),
          reviewedByPersonId: person.id,
          kind: "level",
          agency: "padi",
          level: "open_water",
          identifier: `C-${person.id.slice(0, 8)}`,
          status: "verified",
        },
      );
    }
    const party = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: session.id,
        fullName: "Orla Organizer",
        email: "orla-course@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: session.id,
        fullName: "Stud Ent",
        email: "student-course@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`course party booking failed: ${party.reason}`);
    const memberSeat = party.bookings[1];
    if (!memberSeat) throw new Error("member seat missing");
    const lead = party.bookings[0];
    if (!lead) throw new Error("lead seat missing");

    // An uncarded identity must not take the student's seat over.
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberSeat.bookingId);
    expect(
      await claimPartySeat(db, {
        token,
        fullName: "No Card",
        email: "nocard@example.com",
      }),
    ).toEqual({ ok: false, reason: "course_prerequisite" });
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberSeat.bookingId))
      .limit(1);
    expect(row?.personId).toBe(memberSeat.personId);
    expect(row?.claimedAt).toBeNull();

    // The carded student themselves claims their own seat fine.
    const tokenTwo = await claimTokenFor(db, shop.id, lead.bookingId, memberSeat.bookingId);
    expect(
      await claimPartySeat(db, {
        token: tokenTwo,
        fullName: "Stud Ent",
        email: "student-course@example.com",
      }),
    ).toMatchObject({ ok: true, personId: student.id });
  });

  it("supersedes the placeholder's waiver so the claimant can never board on it", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    // The organizer relayed paperwork the old way: a waiver issued (and even
    // completed) against the placeholder identity.
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: memberOne.bookingId,
    });
    if (!issued.ok) throw new Error("waiver setup failed");
    await db
      .update(waiverRecords)
      .set({ status: "completed", ...diverSignatureFields(), signedName: "Milo Member" })
      .where(eq(waiverRecords.bookingId, memberOne.bookingId));

    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Milo Actual",
      email: "milo@example.com",
    });
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok) throw new Error("unreachable");

    const records = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, memberOne.bookingId));
    const placeholderRecords = records.filter((r) => r.personId !== outcome.personId);
    expect(placeholderRecords.length).toBeGreaterThan(0);
    expect(placeholderRecords.every((r) => r.supersededAt !== null)).toBe(true);

    // Readiness reads the claimant as still owing their own signature.
    const readiness = await getBookingReadiness(db, shop.id, memberOne.bookingId);
    expect(readiness?.status).not.toBe("ready");
    expect(readiness?.blockers.some((blocker) => blocker.code.startsWith("waiver_"))).toBe(true);
  });

  it("revokes every pre-claim capability over the booking, whatever its purpose", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const readiness = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: memberOne.bookingId,
      purpose: "readiness",
    });
    if (!readiness) throw new Error("readiness capability setup failed");
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    const outcome = await claimPartySeat(db, {
      token,
      fullName: "Milo Actual",
      email: "milo@example.com",
    });
    expect(outcome).toMatchObject({ ok: true });

    // The pre-claim readiness link was authority over the placeholder's seat;
    // it must not survive as authority over the claimant's.
    expect(
      await verifyBookingCapability(db, { token: readiness.token, purpose: "readiness" }),
    ).toBeNull();
  });
});
