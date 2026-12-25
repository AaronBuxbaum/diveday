import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { recordSelfDeclaredCards } from "@/db/certifications/self-declared-cards";
import { bookings, cards } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { readinessFixturesFor } from "@/test/substrate-fixtures/db/readiness-test-fixtures";
import {
  createCard,
  deleteCard,
  getBookingReadiness,
  getBookingReadinessDetail,
  listTripReadiness,
  reviewCard,
  upsertTripRequirements,
} from "./readiness";

/** Ids of the shop's live (unarchived) level cards, read straight off the table. */
async function activeCertificationIds(
  db: ReturnType<typeof fileScopedShopContext>["db"],
  shopId: string,
) {
  const rows = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.kind, "level"), eq(cards.shopId, shopId), isNull(cards.deletedAt)));
  return rows.map((row) => row.id);
}

/** Ids of the shop's live (unarchived) specialty cards, read straight off the table. */
async function activeSpecialtyCertificationIds(
  db: ReturnType<typeof fileScopedShopContext>["db"],
  shopId: string,
) {
  const rows = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.kind, "specialty"), eq(cards.shopId, shopId), isNull(cards.deletedAt)));
  return rows.map((row) => row.id);
}

/**
 * File-scoped database: one PGlite for the whole file, and a
 * transaction per test that is rolled back afterwards. Readiness is computed
 * from committed certification, waiver and payment rows the seed already
 * carries; these tests read them and write requirement rows they read back,
 * and none opens a transaction or races another statement.
 */
const ctx = fileScopedShopContext();
const { readinessContext } = readinessFixturesFor(ctx);

describe("trip readiness (in-memory PGlite)", () => {
  it("shares a fail-closed waiver/certification result for a booking and its trip roster", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    const roster = await listTripReadiness(db, shop.id, reef.id);
    const diver = roster.find((row) => row.booking.id === rosterEntry.booking.id);
    expect(diver?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "waiver_not_sent" }),
    );

    const oneBooking = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    expect(oneBooking).toEqual(diver?.readiness);
  });

  it("carries a signed waiver across a diver's other bookings (sign once)", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    const email = rosterEntry.person.email;
    if (!email) throw new Error("demo diver has no email to rebook under");

    // The same diver grabs a spot on a second, non-course trip.
    const upcoming = await upcomingTripsWithCounts(db, shop.id, nowDate());
    const other = upcoming.find(
      (trip) => trip.id !== reef.id && !trip.course && trip.booked < trip.capacity,
    );
    if (!other) throw new Error("expected a second open non-course trip in the seed");
    const booked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: other.id,
      fullName: rosterEntry.person.fullName,
      email,
    });
    if (!booked.ok) throw new Error(`second booking failed: ${booked.reason}`);

    // Isolate the waiver gate on the second trip so the assertion is unambiguous.
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: other.id,
      requiresWaiver: true,
      minimumCertificationLevel: null,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    expect((await getBookingReadiness(db, shop.id, booked.bookingId))?.blockers).toContainEqual(
      expect.objectContaining({ code: "waiver_not_sent" }),
    );

    // Sign the waiver once, on the reef booking.
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: rosterEntry.booking.id,
    });
    if (!issued.ok) throw new Error(`waiver issue failed: ${issued.reason}`);
    const completion = await completeWaiver(db, issued.key, {
      signerName: rosterEntry.person.fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    expect(completion).toMatchObject({ ok: true, status: "completed" });

    // The second booking is now covered without ever being sent its own link.
    const second = await getBookingReadiness(db, shop.id, booked.bookingId);
    expect(second?.blockers).not.toContainEqual(
      expect.objectContaining({ code: "waiver_not_sent" }),
    );
    expect(second).toEqual({ status: "ready", blockers: [] });
  });

  it("resolves a booking's full readiness detail for the no-login diver page", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    const detail = await getBookingReadinessDetail(db, shop.id, rosterEntry.booking.id);
    expect(detail).not.toBeNull();
    expect(detail?.shop.name).toBe(shop.name);
    expect(detail?.trip.title).toBe(reef.title);
    // The same fail-closed engine result staff and the manifest see.
    expect(detail?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "waiver_not_sent" }),
    );
  });

  it("opens nothing for a real booking asked about by another shop", async () => {
    const { db, rosterEntry } = await readinessContext();
    const other = "00000000-0000-4000-8000-000000000000";
    expect(await getBookingReadinessDetail(db, other, rosterEntry.booking.id)).toBeNull();
  });

  it("still names what a cancelled booking's departure asks, and clears nothing", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    await db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.id, rosterEntry.booking.id)));
    const detail = await getBookingReadinessDetail(db, shop.id, rosterEntry.booking.id);
    expect(detail).toMatchObject({
      trip: { id: reef.id },
      requirement: { minimumCertificationLevel: "rescue" },
      siteRequirement: null,
      statedFree: false,
      trainingNoCardAsked: false,
      paidOnlyExtras: false,
      readiness: { status: "blocked", blockers: [{ code: "readiness_unavailable" }] },
    });
  });

  it("fails closed to null for an unknown booking id", async () => {
    const { db, shop } = await readinessContext();
    expect(
      await getBookingReadinessDetail(db, shop.id, "00000000-0000-4000-8000-000000000000"),
    ).toBeNull();
  });

  it("requires review before new card evidence can satisfy a raised trip requirement", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const pending = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "rescue",
      identifier: "PADI-RESCUE-123",
    });
    if (!pending) throw new Error("expected certification to insert");

    const before = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    expect(before?.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_pending" }),
    );
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: pending.id,
      status: "verified",
    });
    expect(await getBookingReadiness(db, shop.id, rosterEntry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("takes a diver's own specialty and nitrox cards without letting either clear a gate", async () => {
    const { db, shop, reef } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: ["deep"],
      requiresNitrox: true,
      requiresPayment: false,
    });

    // Not the first diver on the roster: the seed gives them a *verified*
    // nitrox card, so their nitrox gate is legitimately already open and would
    // prove nothing here. This is a diver the trip is genuinely waiting on for
    // both cards, which is the state the entry forms exist for.
    const roster = await getTripRoster(db, shop.id, reef.id);
    let subject: (typeof roster)[number] | undefined;
    for (const entry of roster) {
      const readiness = await getBookingReadiness(db, shop.id, entry.booking.id);
      const codes = readiness?.blockers.map((blocker) => blocker.code) ?? [];
      if (codes.includes("specialty_missing") && codes.includes("nitrox_missing")) {
        subject = entry;
        break;
      }
    }
    if (!subject) throw new Error("expected a diver short both a specialty and a nitrox card");

    const specialty = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: subject.person.id,
      agency: "padi",
      specialty: "deep",
      identifier: "PADI-DEEP-TYPED",
    });
    const nitrox = await createCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      personId: subject.person.id,
      agency: "padi",
      identifier: "PADI-EANX-TYPED",
    });
    if (!specialty || !nitrox) throw new Error("expected both cards to insert");
    expect(specialty.status).toBe("pending");
    expect(nitrox.status).toBe("pending");

    const after = await getBookingReadiness(db, shop.id, subject.booking.id);
    expect(after?.status).toBe("blocked");
    // Both moved from "we have nothing" to "a staffer has something to check",
    // which is the whole value of the form — and neither cleared.
    expect(after?.blockers).toContainEqual(expect.objectContaining({ code: "specialty_pending" }));
    expect(after?.blockers).toContainEqual(expect.objectContaining({ code: "nitrox_pending" }));
  });

  it("refuses the one-tap confirm on a specialty card the diver typed, and takes it on a sighting", async () => {
    // The reason specialty cards (`cards`, kind = specialty) carry `self_declared_at` at all.
    // Without the stamp a row a diver typed on their readiness link is
    // byte-for-byte a staff transcription, so this tap would promote an
    // invented number to `verified` — the state that clears a depth gate past
    // 18 m.
    const { db, shop, rosterEntry } = await readinessContext();
    const typed = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "deep",
      identifier: "DIVER-TYPED-DEEP",
      selfDeclaredAt: nowDate(),
    });
    if (!typed) throw new Error("expected the typed card to insert");

    // The bare tap a staff-captured card gets is refused here.
    expect(
      await reviewCard(db, {
        kind: "specialty",
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: typed.id,
        status: "verified",
      }),
    ).toEqual({ ok: false, reason: "card_sighting_required" });

    // With the card in the staffer's hand, it goes through — and the number
    // they read off the plastic replaces what the diver typed.
    const sighted = await reviewCard(db, {
      kind: "specialty",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: typed.id,
      status: "verified",
      sighting: { agency: "ssi", identifier: "SSI-REAL-DEEP-42" },
    });
    expect(sighted.ok).toBe(true);
    if (!sighted.ok) throw new Error("expected the sighted review to land");
    expect(sighted.certification).toMatchObject({
      status: "verified",
      agency: "ssi",
      identifier: "SSI-REAL-DEEP-42",
    });
  });

  it("does not let a diver's own typed specialty card count as the shop holding evidence", async () => {
    // `holdsRealCardOutsideLevels` used to count *any* live specialty row, which
    // was right while nothing diver-writable could reach the table. A claim that
    // counted as evidence would suppress the diver's own level declaration.
    const { db, shop, rosterEntry } = await readinessContext();
    await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "wreck",
      identifier: "DIVER-TYPED-WRECK",
      selfDeclaredAt: nowDate(),
    });

    const outcome = await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: rosterEntry.person.id,
      level: "rescue",
    });
    // "card_on_file" would mean the claim was dropped on the strength of a row
    // the diver typed themselves.
    expect(outcome).not.toBe("card_on_file");
  });

  it("opens a depth gate only when a staffer says they've seen the imported card", async () => {
    // The whole point of H-20260725-owner-asked-move-rows's posture: an imported specialty card is verified,
    // and the deep dive still waits. H-20260725-two-findings-dive-domain adds that the tap which opens it has to
    // assert something — a bare click on a spreadsheet-sourced card is what the
    // posture exists to prevent.
    const { db, shop, reef, rosterEntry } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: ["deep"],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const imported = await insertCard(
      db,
      { shopId: shop.id, personId: rosterEntry.person.id },
      {
        kind: "specialty",
        agency: "padi",
        specialty: "deep",
        identifier: "PADI-IMPORTED-DEEP",
        status: "verified",
        importedAt: new Date("2026-07-01T00:00:00Z"),
        importedFromLabel: "Reef Runners",
      },
    );

    // Verified, imported, unconfirmed → the deep dive is blocked, and the blocker
    // names the fix rather than the fault.
    expect(
      (await getBookingReadiness(db, shop.id, rosterEntry.booking.id))?.blockers,
    ).toContainEqual(expect.objectContaining({ code: "specialty_import_unconfirmed" }));

    // The confirm is one tap, the same as the level card's
    // (ADR 20260814-one-tap-imported-card-confirm) — what still holds the gate
    // is that a staffer has to make it, per card.
    const confirmed = await reviewCard(db, {
      kind: "specialty",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: imported.id,
      status: "verified",
    });
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) {
      // Nothing is written into the note on the shop's behalf. A staffer's own
      // words still land there; a claim they never made does not.
      expect(confirmed.certification.reviewNote).toBeNull();
    }
    expect(await getBookingReadiness(db, shop.id, rosterEntry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("gates a required specialty on a verified specialty card, fail-closed", async () => {
    const { db, shop, reef, rosterEntry } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: ["deep"],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const missing = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    expect(missing?.blockers).toContainEqual(
      expect.objectContaining({ code: "specialty_missing" }),
    );

    const pending = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "deep",
      identifier: "PADI-DEEP-77",
    });
    if (!pending) throw new Error("expected specialty certification to insert");
    expect(
      (await getBookingReadiness(db, shop.id, rosterEntry.booking.id))?.blockers,
    ).toContainEqual(expect.objectContaining({ code: "specialty_pending" }));

    // A card this shop captured itself needs no attestation — "Mark certified"
    // already means a staffer looked the number up with the agency (H-20260725-two-findings-dive-domain).
    const reviewed = await reviewCard(db, {
      kind: "specialty",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: pending.id,
      status: "verified",
    });
    expect(reviewed.ok).toBe(true);
    expect(await getBookingReadiness(db, shop.id, rosterEntry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("gates a required nitrox card, fail-closed, on a trip requirement", async () => {
    const { db, shop, reef } = await readinessContext();
    // Pick a booked diver who has no nitrox card on file yet.
    const roster = await getTripRoster(db, shop.id, reef.id);
    const nitroxHolders = new Set(
      (
        await db
          .select({ personId: cards.personId })
          .from(cards)
          .where(and(eq(cards.kind, "nitrox"), eq(cards.shopId, shop.id), isNull(cards.deletedAt)))
      ).map((r) => r.personId),
    );
    const entry = roster.find((r) => !nitroxHolders.has(r.person.id));
    if (!entry) throw new Error("expected a booked diver without a nitrox card");

    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: [],
      requiresNitrox: true,
      requiresPayment: false,
    });
    expect((await getBookingReadiness(db, shop.id, entry.booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "nitrox_missing" }),
    );

    const pending = await createCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      personId: entry.person.id,
      agency: "padi",
      identifier: "EANX-READY-9",
    });
    if (!pending) throw new Error("expected nitrox certification to insert");
    expect((await getBookingReadiness(db, shop.id, entry.booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "nitrox_pending" }),
    );

    await reviewCard(db, {
      kind: "nitrox",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: pending.id,
      status: "verified",
    });
    expect(await getBookingReadiness(db, shop.id, entry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("does not leak specialty certifications across shops", async () => {
    const { db, rosterEntry } = await readinessContext();
    expect(
      await createCard(db, {
        kind: "specialty",
        shopId: "00000000-0000-4000-8000-000000000000",
        personId: rosterEntry.person.id,
        agency: "padi",
        specialty: "wreck",
        identifier: "NOT-OURS-SPECIALTY",
      }),
    ).toBeNull();
    expect(
      await activeSpecialtyCertificationIds(db, "00000000-0000-4000-8000-000000000000"),
    ).toEqual([]);
  });

  it("does not leak certifications across shops", async () => {
    const { db, rosterEntry } = await readinessContext();
    expect(
      await createCard(db, {
        kind: "level",
        shopId: "00000000-0000-4000-8000-000000000000",
        personId: rosterEntry.person.id,
        agency: "padi",
        level: "open_water",
        identifier: "NOT-OURS",
      }),
    ).toBeNull();
    expect(await activeCertificationIds(db, "00000000-0000-4000-8000-000000000000")).toEqual([]);
  });

  it("archives a level card so it stops counting and drops out of the shop list", async () => {
    const { db, shop, reef, rosterEntry, staffId } = await readinessContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "rescue",
      identifier: "PADI-RESCUE-DELETE",
    });
    if (!card) throw new Error("expected certification to insert");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
    });
    expect(await getBookingReadiness(db, shop.id, rosterEntry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });

    expect(
      await deleteCard(db, {
        kind: "level",
        shopId: shop.id,
        certificationId: card.id,
        deletedByPersonId: staffId,
      }),
    ).toBe(true);
    const after = await getBookingReadiness(db, shop.id, rosterEntry.booking.id);
    // With the rescue card archived the diver falls back to their lower seeded
    // card, so readiness re-blocks — an archived card no longer counts.
    expect(after?.status).toBe("blocked");
    expect(after?.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
    // It leaves the active shop list…
    expect(await activeCertificationIds(db, shop.id)).not.toContain(card.id);
    // …but the archived slot is freed, so the same card number can be recaptured.
    const recaptured = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "rescue",
      identifier: "PADI-RESCUE-DELETE",
    });
    expect(recaptured).not.toBeNull();
  });

  it("refuses a level card whose identifier only differs by case from a live one (CR-009)", async () => {
    const { db, shop, rosterEntry } = await readinessContext();
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "rescue",
      identifier: "ab1234",
    });
    expect(card).not.toBeNull();
    const duplicate = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "rescue",
      identifier: "AB1234",
    });
    expect(duplicate).toBeNull();
  });

  it("refuses a specialty card whose identifier only differs by case from a live one (CR-009)", async () => {
    const { db, shop, rosterEntry } = await readinessContext();
    const card = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "wreck",
      identifier: "wr9999",
    });
    expect(card).not.toBeNull();
    const duplicate = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "wreck",
      identifier: "WR9999",
    });
    expect(duplicate).toBeNull();
  });

  it("refuses to archive a level card through another shop's id", async () => {
    const { db, shop, rosterEntry, staffId } = await readinessContext();
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-OW-KEEP",
    });
    if (!card) throw new Error("expected certification to insert");
    expect(
      await deleteCard(db, {
        kind: "level",
        shopId: "00000000-0000-4000-8000-000000000000",
        certificationId: card.id,
        deletedByPersonId: staffId,
      }),
    ).toBe(false);
    expect(await activeCertificationIds(db, shop.id)).toContain(card.id);
  });

  it("archives a specialty card, shop-scoped", async () => {
    const { db, shop, rosterEntry, staffId } = await readinessContext();
    const card = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: rosterEntry.person.id,
      agency: "padi",
      specialty: "wreck",
      identifier: "PADI-WRECK-DELETE",
    });
    if (!card) throw new Error("expected specialty certification to insert");
    expect(
      await deleteCard(db, {
        kind: "specialty",
        shopId: "00000000-0000-4000-8000-000000000000",
        certificationId: card.id,
        deletedByPersonId: staffId,
      }),
    ).toBe(false);
    expect(
      await deleteCard(db, {
        kind: "specialty",
        shopId: shop.id,
        certificationId: card.id,
        deletedByPersonId: staffId,
      }),
    ).toBe(true);
    expect(await activeSpecialtyCertificationIds(db, shop.id)).not.toContain(card.id);
  });
});
