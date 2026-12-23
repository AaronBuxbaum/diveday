import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  restoreBooking,
} from "@/db/bookings/bookings";
import { askForDeparture } from "@/db/bookings/interests";
import type { AppDb } from "@/db/client";
import { setBookingNitrox } from "@/db/gear/nitrox";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { bookings, courses, tripRequirements, tripsWithDeleted, waiverRecords } from "@/db/schema";
import { getTripRoster, listStaff, setTripParticipantTerms } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest } from "@/db/waivers/waivers";
import { getReadyPageData } from "@/features/boarding/ready";
import { serializeManifests } from "@/lib/boarding/offline-manifests";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { liveSeat } from "@/test/ready-page";
import { formBuddyTeam } from "./buddy-teams";
import { getTripManifest } from "./manifests";
import { change, limits } from "./participant-types.test-support";
import { listTripReadiness } from "./readiness";

const ctx = fileScopedShopContext();

/**
 * **Who is aboard, and what each of them is doing** (ADR
 * 20261007-participant-types).
 *
 * Every test here starts from the Benwood reef trip: three divers booked, no
 * buddy teams, no course. Each one sets the two limits it is about by hand, so
 * the arithmetic it checks is on the page rather than in the seed.
 *
 * The subject is the booking transaction and its trip-row lock, run inside the
 * file's rolled-back transaction as a savepoint. PGlite is one connection, so
 * the lock is uncontended either way; contention is a `*.postgres.test.ts`
 * question.
 */
async function benwood() {
  const { db, shop } = ctx;
  const tripRows = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = tripRows.find((row) => row.title.startsWith("Two-Tank Reef — Benwood"));
  if (!trip) throw new Error("demo Benwood trip missing");
  const roster = await getTripRoster(db, shop.id, trip.id);
  if (roster.length !== 3) throw new Error("expected three Benwood bookings");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  return { db, shop, trip, roster, staff: staff.person };
}

let seq = 0;
async function seat(
  db: AppDb,
  shopId: string,
  tripId: string,
  participantType: ParticipantType,
  actor: "staff" | "public" = "staff",
) {
  seq += 1;
  return createBooking(db, {
    actor,
    shopId,
    tripId,
    participantType,
    fullName: `Guest ${seq}`,
    email: `guest-${seq}-${participantType}@example.com`,
  });
}

describe("two limits on one boat", () => {
  it("counts everyone against the boat and only divers against the diver seats", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 6, 4);

    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({ ok: true });
    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({
      ok: false,
      reason: "divers_full",
    });
    expect(await seat(db, shop.id, trip.id, "snorkeler")).toMatchObject({ ok: true });
    expect(await seat(db, shop.id, trip.id, "rider")).toMatchObject({ ok: true });
    expect(await seat(db, shop.id, trip.id, "rider")).toMatchObject({
      ok: false,
      reason: "trip_full",
    });
    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({
      ok: false,
      reason: "trip_full",
    });

    const roster = await getTripRoster(db, shop.id, trip.id);
    expect(roster).toHaveLength(6);
    expect(roster.filter((row) => row.booking.participantType === "diver")).toHaveLength(4);
  });

  it("a diver limit at or above the boat's capacity binds nothing", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 5, 5);
    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({ ok: true });
    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({ ok: true });
    expect(await seat(db, shop.id, trip.id, "rider")).toMatchObject({
      ok: false,
      reason: "trip_full",
    });
  });

  it("rolls a whole party back when one diver in it finds no diver seat", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, 4);
    await db
      .update(tripsWithDeleted)
      .set({ riderPriceCents: 2500 })
      .where(eq(tripsWithDeleted.id, trip.id));
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Ana",
        email: "ana@example.com",
        participantType: "rider",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Ben",
        email: "ben@example.com",
        participantType: "diver",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Cy",
        email: "cy@example.com",
        participantType: "diver",
      },
    ]);
    expect(outcome).toMatchObject({ ok: false, reason: "divers_full", failedIndex: 2 });
    expect(await getTripRoster(db, shop.id, trip.id)).toHaveLength(3);
  });

  it("restores a cancelled diver's seat only while a diver seat is free", async () => {
    const { db, shop, trip, roster } = await benwood();
    const leaving = roster[0];
    if (!leaving) throw new Error("roster empty");
    await cancelBooking(db, shop.id, leaving.booking.id);
    await limits(db, trip.id, 8, 3);
    // Someone else took the diver seat that opened.
    expect(await seat(db, shop.id, trip.id, "diver")).toMatchObject({ ok: true });
    expect(await restoreBooking(db, shop.id, leaving.booking.id)).toBe("divers_full");
  });
});

describe("the gates a non-diver is not asked to clear", () => {
  it("asks a diver for the trip's card and never a rider or a snorkeler, while all three still owe a waiver", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    await db
      .update(tripRequirements)
      .set({
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: [],
        requiresNitrox: true,
      })
      .where(and(eq(tripRequirements.tripId, trip.id), eq(tripRequirements.shopId, shop.id)));

    const diver = await seat(db, shop.id, trip.id, "diver");
    const rider = await seat(db, shop.id, trip.id, "rider");
    const snorkeler = await seat(db, shop.id, trip.id, "snorkeler");
    if (!diver.ok || !rider.ok || !snorkeler.ok) throw new Error("setup failed");

    const rows = await listTripReadiness(db, shop.id, trip.id);
    const codesOf = (bookingId: string) =>
      rows.find((row) => row.booking.id === bookingId)?.readiness.blockers.map((b) => b.code) ?? [];
    const certCodes = (codes: string[]) =>
      codes.filter((code) => code.startsWith("certification_") || code.startsWith("nitrox_"));

    expect(certCodes(codesOf(diver.bookingId)).length).toBeGreaterThan(0);
    for (const bookingId of [rider.bookingId, snorkeler.bookingId]) {
      const codes = codesOf(bookingId);
      expect(certCodes(codes)).toEqual([]);
      // The waiver is still everyone's (H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit): nobody has signed yet.
      expect(codes.some((code) => code.startsWith("waiver_"))).toBe(true);
      expect(rows.find((row) => row.booking.id === bookingId)?.readiness.status).toBe("blocked");
    }
  });

  it("never holds a rider on a referral or a refusal, and holds a snorkeler on both (H-20261009-rider-snorkeler-medical)", async () => {
    const { db, shop, trip, staff } = await benwood();
    await limits(db, trip.id, 8, null);
    for (const hold of ["referral", "refusal"] as const) {
      const rider = await seat(db, shop.id, trip.id, "rider");
      const snorkeler = await seat(db, shop.id, trip.id, "snorkeler");
      if (!rider.ok || !snorkeler.ok) throw new Error("setup failed");
      await heldRelease(db, shop.id, rider.bookingId, hold, staff.id);
      await heldRelease(db, shop.id, snorkeler.bookingId, hold, staff.id);

      const rows = await listTripReadiness(db, shop.id, trip.id);
      const codesOf = (bookingId: string) =>
        rows.find((row) => row.booking.id === bookingId)?.readiness.blockers.map((b) => b.code) ??
        [];
      const medical = hold === "referral" ? "medical_review" : "medical_not_cleared";
      expect(codesOf(rider.bookingId)).not.toContain(medical);
      // Signed is signed: the held release is the rider's release.
      expect(codesOf(rider.bookingId).filter((code) => code.startsWith("waiver_"))).toEqual([]);
      expect(codesOf(snorkeler.bookingId)).toContain(medical);
    }
  });

  it("boards a rider past a referral or a refusal with a riding-only warning, online and offline (H-20261009-rider-snorkeler-medical)", async () => {
    const { db, shop, trip, staff } = await benwood();
    await limits(db, trip.id, 8, null);
    const refused = await seat(db, shop.id, trip.id, "rider");
    const referred = await seat(db, shop.id, trip.id, "rider");
    const snorkeler = await seat(db, shop.id, trip.id, "snorkeler");
    if (!refused.ok || !referred.ok || !snorkeler.ok) throw new Error("setup failed");
    await heldRelease(db, shop.id, refused.bookingId, "refusal", staff.id);
    await heldRelease(db, shop.id, referred.bookingId, "referral", staff.id);
    await heldRelease(db, shop.id, snorkeler.bookingId, "refusal", staff.id);

    const manifest = await getTripManifest(db, shop.id, trip.id);
    if (!manifest) throw new Error("manifest missing");
    const rowOf = (bookingId: string) =>
      manifest.divers.find((diver) => diver.bookingId === bookingId);
    // Never a medical blocker for the rider, and never silent either.
    expect(rowOf(refused.bookingId)?.readiness.blockers.map((b) => b.code)).not.toContain(
      "medical_not_cleared",
    );
    expect(rowOf(refused.bookingId)?.riderMedicalHold).toMatchObject({
      kind: "not_cleared",
      evaluatedOn: "2026-01-01",
    });
    expect(rowOf(referred.bookingId)?.riderMedicalHold?.kind).toBe("referral");
    // A snorkeler is blocked by the record instead, so carries no rider warning.
    expect(rowOf(snorkeler.bookingId)?.riderMedicalHold ?? null).toBeNull();
    const offline = serializeManifests({
      manifests: [manifest],
      shop: { ...shop, emergencyReference: EMPTY_EMERGENCY_REFERENCE },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const offlineRow = (bookingId: string) =>
      offline.manifests[0]?.divers.find((diver) => diver.bookingId === bookingId);
    expect(offlineRow(refused.bookingId)?.medicalWarnings).toEqual({
      ridingNotClearedOn: "2026-01-01",
    });
    expect(offlineRow(referred.bookingId)?.medicalWarnings?.ridingReferredOn).toBeDefined();
    expect(offlineRow(snorkeler.bookingId)?.medicalWarnings).toBeUndefined();
  });

  it("warns at the rail about a retired refusal signed after a rider's clean release (H-20261009-rider-snorkeler-medical)", async () => {
    const { db, shop, trip, staff } = await benwood();
    await limits(db, trip.id, 8, null);
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!rider.ok) throw new Error("setup failed");
    // S2: the physician's "no", later retired so the seat could take a new link.
    await heldRelease(db, shop.id, rider.bookingId, "refusal", staff.id);
    await db
      .update(waiverRecords)
      .set({ supersededAt: nowDate() })
      .where(eq(waiverRecords.bookingId, rider.bookingId));
    // S1: a clean release signed before it, which the rider path falls back to.
    await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: rider.bookingId,
      actorPersonId: staff.id,
    });
    const earlier = new Date(nowDate().getTime() - 24 * 60 * 60 * 1000);
    await db
      .update(waiverRecords)
      .set({
        status: "completed",
        signedName: "Guest",
        signedAt: earlier,
        signatureMethod: "typed_consent",
        completedAt: earlier,
        consentedAt: earlier,
      })
      .where(and(eq(waiverRecords.bookingId, rider.bookingId), isNull(waiverRecords.supersededAt)));

    const manifest = await getTripManifest(db, shop.id, trip.id);
    const row = manifest?.divers.find((diver) => diver.bookingId === rider.bookingId);
    expect(row?.riderMedicalHold).toMatchObject({ kind: "not_cleared", evaluatedOn: "2026-01-01" });
  });

  it("still asks a rider whose held release has aged out to sign again (H-20261009-rider-snorkeler-medical)", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!rider.ok) throw new Error("setup failed");
    await heldRelease(db, shop.id, rider.bookingId, "referral");
    const longAgo = new Date(nowDate().getTime() - 400 * 24 * 60 * 60 * 1000);
    await db
      .update(waiverRecords)
      .set({ signedAt: longAgo, completedAt: longAgo, consentedAt: longAgo })
      .where(eq(waiverRecords.bookingId, rider.bookingId));

    const row = (await listTripReadiness(db, shop.id, trip.id)).find(
      (candidate) => candidate.booking.id === rider.bookingId,
    );
    expect(row?.readiness.status).toBe("blocked");
    expect(row?.readiness.blockers.map((b) => b.code)).toContain("waiver_lapsed");
    const fresh = await issueWaiverRequest(db, { shopId: shop.id, bookingId: rider.bookingId });
    expect(fresh).toMatchObject({ ok: true });
  });

  it("keeps a referral nobody cleared holding the diver's other seats after the rider's seat takes a fresh link (H-20261006-medical-holds-every-departure)", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!rider.ok) throw new Error("setup failed");
    // Trip A: a referral parked thirteen months ago that no physician answered.
    await heldRelease(db, shop.id, rider.bookingId, "referral");
    const longAgo = new Date(nowDate().getTime() - 400 * 24 * 60 * 60 * 1000);
    await db
      .update(waiverRecords)
      .set({ signedAt: longAgo, completedAt: longAgo, consentedAt: longAgo })
      .where(eq(waiverRecords.bookingId, rider.bookingId));
    const [referral] = await db
      .select({ id: waiverRecords.id, personId: waiverRecords.personId })
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, rider.bookingId));
    if (!referral) throw new Error("referral missing");

    // Trip B: the same person, diving.
    const other = (await upcomingTripsWithCounts(db, shop.id)).find(
      (row) => row.id !== trip.id && !row.conditionsHold && row.courseId === null,
    );
    if (!other) throw new Error("a second demo trip is missing");
    await limits(db, other.id, 40, null);
    const diving = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: other.id,
      participantType: "diver",
      personId: referral.personId,
    });
    if (!diving.ok) throw new Error(`trip B seat failed: ${diving.reason}`);
    const rowOnB = async () =>
      (await listTripReadiness(db, shop.id, other.id)).find(
        (row) => row.booking.id === diving.bookingId,
      );
    const codesOnB = async () => (await rowOnB())?.readiness.blockers.map((b) => b.code) ?? [];
    expect(await codesOnB()).toContain("medical_review");

    // Staff send the rider a fresh link on trip A. The old record is
    // superseded so the seat can carry it; the referral is still unanswered.
    const fresh = await issueWaiverRequest(db, { shopId: shop.id, bookingId: rider.bookingId });
    expect(fresh).toMatchObject({ ok: true });
    expect(await codesOnB()).toContain("medical_review");
    expect(await codesOnB()).not.toContain("waiver_lapsed");

    // The rider signs the fresh link clean. A later clean release stands over
    // the referral by decision, and the seat warns about it.
    const now = nowDate();
    await db
      .update(waiverRecords)
      .set({
        status: "completed",
        signedName: "Guest",
        signedAt: now,
        signatureMethod: "typed_consent",
        completedAt: now,
        consentedAt: now,
      })
      .where(and(eq(waiverRecords.bookingId, rider.bookingId), isNull(waiverRecords.supersededAt)));
    const after = await rowOnB();
    const blockers = after?.readiness.blockers.map((b) => b.code) ?? [];
    expect(blockers).not.toContain("medical_review");
    expect(blockers.filter((code) => code.startsWith("waiver_"))).toEqual([]);
    expect(after?.overriddenReferral).toMatchObject({
      recordId: referral.id,
      personId: referral.personId,
    });
  });

  it("refuses an unpriced snorkeler or rider on a course session", async () => {
    const { db, shop, trip } = await benwood();
    const [course] = await db
      .insert(courses)
      .values({ shopId: shop.id, title: "Participant course", slug: `participant-${trip.id}` })
      .returning();
    if (!course) throw new Error("course setup failed");
    await db
      .update(tripsWithDeleted)
      .set({ courseId: course.id })
      .where(eq(tripsWithDeleted.id, trip.id));

    for (const type of ["snorkeler", "rider"] as const) {
      expect(await seat(db, shop.id, trip.id, type)).toMatchObject({
        ok: false,
        reason: "participant_type_unavailable",
      });
    }
  });

  it("will not store a nitrox request on a seat that does not dive", async () => {
    const { db, shop, trip } = await benwood();
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!rider.ok) throw new Error("rider not seated");
    await expect(
      db.update(bookings).set({ wantsNitrox: true }).where(eq(bookings.id, rider.bookingId)),
    ).rejects.toThrow();
  });

  it("keeps a buddy team to divers", async () => {
    const { db, shop, trip, roster, staff } = await benwood();
    const rider = await seat(db, shop.id, trip.id, "rider");
    const first = roster[0];
    if (!rider.ok || !first) throw new Error("setup failed");
    expect(
      await formBuddyTeam(db, {
        shopId: shop.id,
        tripId: trip.id,
        members: [
          { kind: "diver", bookingId: first.booking.id },
          { kind: "diver", bookingId: rider.bookingId },
        ],
        recordedByPersonId: staff.id,
      }),
    ).toMatchObject({ ok: false, reason: "not_a_diver" });
  });
});

describe("the doors around a seat that is not a diver's", () => {
  it("never gives a snorkeler or a rider a nitrox fill, rather than throwing on the column's check", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!rider.ok) throw new Error("rider not seated");
    expect(
      await setBookingNitrox(db, {
        shopId: shop.id,
        bookingId: rider.bookingId,
        wantsNitrox: true,
      }),
    ).toMatchObject({ ok: true, wantsNitrox: false });
  });

  it("keeps the wait list open when the boat has room but every diver's seat is taken", async () => {
    const { db, shop, trip } = await benwood();
    // Three divers aboard, three diver seats, room for eight.
    await limits(db, trip.id, 8, 3);
    const outcome = await askForDeparture(db, {
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Wren Diver",
      email: "wren@example.com",
    });
    expect(outcome).not.toMatchObject({ ok: false, reason: "trip_available" });
    expect(outcome).toMatchObject({ ok: true });
  });

  it("carries what the seat was sold as onto the manifest row", async () => {
    const { db, shop, trip, roster, staff } = await benwood();
    const first = roster[0];
    if (!first) throw new Error("roster empty");
    await change(
      db,
      { shopId: shop.id, tripId: trip.id, actorPersonId: staff.id },
      first.booking.id,
      "rider",
    );
    const manifest = await getTripManifest(db, shop.id, trip.id);
    expect(manifest?.divers.find((row) => row.bookingId === first.booking.id)).toMatchObject({
      participantType: "rider",
      bookedAs: "diver",
    });
  });
});

describe("the public form sells only what the departure prices", () => {
  it("refuses a public rider seat on a departure that names no rider price, and takes it once one is named", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    expect(await seat(db, shop.id, trip.id, "rider", "public")).toMatchObject({
      ok: false,
      reason: "participant_type_unavailable",
    });
    // Staff may still seat one; the anonymous form may not.
    expect(await seat(db, shop.id, trip.id, "rider")).toMatchObject({ ok: true });
    await db
      .update(tripsWithDeleted)
      .set({ riderPriceCents: 0 })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await seat(db, shop.id, trip.id, "rider", "public")).toMatchObject({ ok: true });
  });
});

describe("the diver's own page asks for the seat's own price", () => {
  it("offers pay to a diver and never to a rider whose seat the shop gives away", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    await upsertShopStripeAccount(db, shop.id, "acct_ready_types");
    await setShopStripeAccountStatus(db, "acct_ready_types", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    await db
      .update(tripsWithDeleted)
      .set({ riderPriceCents: 0 })
      .where(eq(tripsWithDeleted.id, trip.id));
    const diver = await seat(db, shop.id, trip.id, "diver");
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!diver.ok || !rider.ok) throw new Error("setup seats refused");

    const diverPage = liveSeat(await getReadyPageData(db, diver.bookingId));
    const riderPage = liveSeat(await getReadyPageData(db, rider.bookingId));
    expect(riderPage.participantType).toBe("rider");
    // The rider's seat is free, so there is nothing to pay, even though the
    // trip's dive fare is set and the shop takes cards.
    expect(riderPage.canPay).toBe(false);
    expect(diverPage.canPay).toBe(true);
  });
});

describe("the manifest counts everyone", () => {
  it("lists a snorkeler and a rider beside the divers, typed, and counts all five", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    const snorkeler = await seat(db, shop.id, trip.id, "snorkeler");
    const rider = await seat(db, shop.id, trip.id, "rider");
    if (!snorkeler.ok || !rider.ok) throw new Error("setup failed");

    const manifest = await getTripManifest(db, shop.id, trip.id);
    expect(manifest?.divers).toHaveLength(5);
    expect(manifest?.summary.totalDivers).toBe(5);
    expect(manifest?.summary.byType).toEqual({ diver: 3, snorkeler: 1, rider: 1 });
    expect(manifest?.divers.find((row) => row.bookingId === rider.bookingId)?.participantType).toBe(
      "rider",
    );
    // A rider is a body the crew calls like any other: awaiting until called.
    expect(manifest?.summary.awaiting).toBe(5);
  });
});

describe("the manifest packs each seat its own kit", () => {
  it("names a snorkeler's surface kit only, never the dive kit on file", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    const snorkeler = await seat(db, shop.id, trip.id, "snorkeler");
    if (!snorkeler.ok) throw new Error("setup failed");
    const [row] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, snorkeler.bookingId));
    if (!row) throw new Error("booking missing");
    await recordRentalFit(db, {
      shopId: shop.id,
      personId: row.personId,
      rentsBcd: true,
      rentsRegulator: true,
      rentsMask: false,
      rentsFins: true,
      bcdSize: fitSize.parse("M"),
      finSize: fitSize.parse("M"),
    });

    const manifest = await getTripManifest(db, shop.id, trip.id);
    const fit = manifest?.divers.find((d) => d.bookingId === snorkeler.bookingId)?.rentalFit;
    const kinds = fit?.state === "rents" ? fit.items.map((item) => item.kind) : [];
    expect(kinds).toContain("fins");
    expect(kinds).not.toContain("bcd");
    expect(kinds).not.toContain("regulator");
  });
});

describe("setTripParticipantTerms", () => {
  it("saves prices and a diver limit, and refuses a limit below the divers aboard", async () => {
    const { db, shop, trip } = await benwood();
    await limits(db, trip.id, 8, null);
    expect(
      await setTripParticipantTerms(db, shop.id, trip.id, {
        snorkelerPriceCents: 4500,
        riderPriceCents: 0,
        diverCapacity: 6,
      }),
    ).toEqual({ ok: true });
    const [row] = await db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, trip.id));
    expect(row).toMatchObject({ snorkelerPriceCents: 4500, riderPriceCents: 0, diverCapacity: 6 });

    expect(
      await setTripParticipantTerms(db, shop.id, trip.id, {
        snorkelerPriceCents: null,
        riderPriceCents: null,
        diverCapacity: 2,
      }),
    ).toEqual({ ok: false, reason: "diver_seats_below_booked", detail: { divers: 3 } });
    expect(
      await setTripParticipantTerms(db, shop.id, trip.id, {
        snorkelerPriceCents: null,
        riderPriceCents: null,
        diverCapacity: 9,
      }),
    ).toEqual({ ok: false, reason: "invalid" });
  });
});

/**
 * A release signed on this seat that a medical answer parked: a referral no
 * physician has answered, or one a physician refused. Signed now, so the
 * signature itself is current.
 */
async function heldRelease(
  db: AppDb,
  shopId: string,
  bookingId: string,
  hold: "referral" | "refusal",
  staffId?: string,
) {
  await issueWaiverRequest(db, { shopId, bookingId });
  const at = nowDate();
  await db
    .update(waiverRecords)
    .set({
      status: "medical_review",
      medicalReviewRequired: true,
      signedName: "Guest",
      signedAt: at,
      signatureMethod: "typed_consent",
      completedAt: at,
      consentedAt: at,
      ...(hold === "refusal"
        ? {
            medicalClearanceDeclinedAt: at,
            medicalClearanceDeclinedByPersonId: staffId,
            medicalClearanceEvaluatedOn: "2026-01-01",
            medicalClearancePhysicianName: "Dr. Reyes",
          }
        : {}),
    })
    .where(eq(waiverRecords.bookingId, bookingId));
}
