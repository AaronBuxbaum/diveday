import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard, reviewCard } from "@/db/boarding/readiness";
import { cancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, rentalFitProfiles } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import {
  applyPaidRentalKindsToFit,
  confirmRentalFitSize,
  fitConfirmationForDiver,
  getRentalFit,
  listTripPrepDivers,
  recordPaidRentalKinds,
  recordRentalFit,
  rentalFitByBooking,
} from "./rental-fit";
import { baseFitInput, bookVisitor } from "./rental-fit.test-support";

async function context() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("open trip missing");
  return { db, shop, shopId: shop.id, tripId: open.id };
}

const ctx = fileScopedShopContext();

/**
 * **Recall, not inference** (ADR 20260904-reef-all-the-way-down, D14).
 *
 * The diver-facing half of the evening's "Keep it": one sentence naming the
 * staffer, the piece and roughly when. The reader's refusals matter as much as
 * its answer — a half-present confirmation renders no sentence, which is what
 * stops "somebody kept your BCD" reaching a diver after the staffer who did it
 * was anonymized. What the writer may move is guarded beside `confirmRentalFitSize`
 * below; here the rule is that only the kept piece changed.
 */
describe("fitConfirmationForDiver", () => {
  it("reads back who kept which piece, and when", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Kept Fit");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Keiko Tanaka");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    expect(
      await confirmRentalFitSize(db, {
        shopId,
        personId,
        kind: "bcd",
        size: "L",
        confirmedByPersonId: staffId,
      }),
    ).toBe("saved");

    const fit = await getRentalFit(db, shopId, personId);
    expect(await fitConfirmationForDiver(db, shopId, personId)).toEqual({
      staffFullName: "Keiko Tanaka",
      item: "bcd",
      confirmedAt: fit?.fitConfirmedAt,
    });
    // Only the piece that was kept moved. The rest of the fit is where the
    // diver left it, which is what stops one evening tap rewriting a record.
    expect(fit?.wetsuitSize).toBe("3 mm / M");
    expect(fit?.finSize).toBe("M");
    expect(fit?.weightPreference).toBe("12 lbs");
  });

  it("says nothing at all with no confirmation on file", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nothing To Keep");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });

  it("says nothing at all when the staffer who kept it is gone", async () => {
    // The erasure path nulls `fit_confirmed_by`. A line reading "somebody kept
    // your BCD" would be worse than no line, so the whole thing ages out.
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Anonymized Keeper");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Gone Keeper");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    await confirmRentalFitSize(db, {
      shopId,
      personId,
      kind: "bcd",
      size: "L",
      confirmedByPersonId: staffId,
    });
    await db
      .update(rentalFitProfiles)
      .set({ fitConfirmedBy: null })
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)));

    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });

  it("says nothing when only the clock was stamped", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Half A Record");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Half Keeper");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    await db
      .update(rentalFitProfiles)
      .set({ fitConfirmedAt: new Date("2026-09-01T12:00:00Z"), fitConfirmedBy: staffId })
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)));

    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });
});

describe("listTripPrepDivers", () => {
  it("lists the active roster with fit and live nitrox verification", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId: fittedBooking, personId: fittedPerson } = await bookVisitor(
      db,
      shopId,
      tripId,
      "Nora Quinn",
    );
    const { bookingId: bareBooking } = await bookVisitor(db, shopId, tripId, "Priya Patel");
    await recordRentalFit(db, baseFitInput(shopId, fittedPerson));

    const cert = await createCard(db, {
      kind: "nitrox",
      shopId,
      personId: fittedPerson,
      agency: "padi",
      identifier: "NX-PREP-1",
    });
    if (!cert) throw new Error("cert insert failed");
    await reviewCard(db, {
      kind: "nitrox",
      reviewedByPersonId: await cardReviewerId(db, shopId),
      shopId,
      certificationId: cert.id,
      status: "verified",
    });

    const rows = await listTripPrepDivers(db, shopId, tripId);
    const fitted = rows.find((r) => r.bookingId === fittedBooking);
    const bare = rows.find((r) => r.bookingId === bareBooking);
    expect(fitted).toMatchObject({ fullName: "Nora Quinn", hasVerifiedNitroxCard: true });
    expect(fitted?.fit).toMatchObject({ bcdSize: "M" });
    expect(bare).toMatchObject({
      fullName: "Priya Patel",
      fit: null,
      hasVerifiedNitroxCard: false,
    });
  });

  it("excludes a canceled booking from the active roster", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await cancelBooking(db, shopId, bookingId);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.some((r) => r.bookingId === bookingId)).toBe(false);
  });

  it("packs nothing of the matched diver's for a held seat (issue #2144)", async () => {
    // A held seat may be somebody else on the matched record: a child booked
    // with a parent's email. The parent's sizes and verified nitrox card are
    // facts about the parent, never about whoever walks up the gangway.
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    const confirmed = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Ruth Ames", null);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.find((r) => r.bookingId === held.bookingId)).toMatchObject({
      fullName: "Tom Marsh",
      fit: null,
      hasVerifiedNitroxCard: false,
      identityHeld: true,
    });
    expect(rows.find((r) => r.bookingId === confirmed.bookingId)).toMatchObject({
      fullName: "Ruth Ames",
      fit: { bcdSize: "M" },
      hasVerifiedNitroxCard: true,
      identityHeld: false,
    });

    const fits = await rentalFitByBooking(db, shopId, tripId);
    expect(fits.get(held.bookingId)).toBeNull();
    expect(fits.get(confirmed.bookingId)).toMatchObject({ bcdSize: "M" });
  });
});

describe("paid rental kinds on a held seat (dive-domain review of issue #2144)", () => {
  it("keeps what the checkout charged for on the booking and lists it for a held seat only", async () => {
    // The fit is the matched person's and is never written from a held seat's
    // checkout, so the booking itself is the only place the paid gear lives.
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    const confirmed = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Ruth Ames", null);
    for (const seat of [held, confirmed]) {
      await recordPaidRentalKinds(db, {
        shopId,
        bookingId: seat.bookingId,
        kinds: ["wetsuit", "nitrox", "bogus", "regulator", "wetsuit"],
      });
    }

    const [stored] = await db
      .select({ kinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(eq(bookings.id, held.bookingId));
    expect(stored?.kinds).toEqual(["wetsuit", "regulator"]);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.find((r) => r.bookingId === held.bookingId)?.paidRentalKinds).toEqual([
      "wetsuit",
      "regulator",
    ]);
    // A confirmed seat's fit already carries it; the list would double the rack.
    expect(rows.find((r) => r.bookingId === confirmed.bookingId)?.paidRentalKinds).toEqual([]);
  });

  it("never writes another shop's booking", async () => {
    const { db, shopId, tripId } = await context();
    const seat = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    const written = await recordPaidRentalKinds(db, {
      shopId: "00000000-0000-4000-8000-000000000000",
      bookingId: seat.bookingId,
      kinds: ["bcd"],
    });
    expect(written).toBe(false);
    const [stored] = await db
      .select({ kinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(eq(bookings.id, seat.bookingId));
    expect(stored?.kinds).toEqual([]);
  });

  it("applies the paid pieces to the fit once the desk has confirmed who it is", async () => {
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    await recordPaidRentalKinds(db, {
      shopId,
      bookingId: held.bookingId,
      kinds: ["regulator", "dive_computer"],
    });

    // Still held: the fit is somebody's whose identity is unproven.
    expect(await applyPaidRentalKindsToFit(db, { shopId, bookingId: held.bookingId })).toBe(false);
    expect(await getRentalFit(db, shopId, held.personId)).toMatchObject({
      rentsBcd: true,
      rentsRegulator: false,
    });

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, identityBookedAs: null })
      .where(eq(bookings.id, held.bookingId));
    expect(await applyPaidRentalKindsToFit(db, { shopId, bookingId: held.bookingId })).toBe(true);
    // The checkout's own rule: every piece is the selection, sizes untouched.
    expect(await getRentalFit(db, shopId, held.personId)).toMatchObject({
      rentsBcd: false,
      rentsRegulator: true,
      rentsDiveComputer: true,
      rentsWetsuit: false,
      bcdSize: "M",
    });
  });
});

/**
 * A booked diver with a fit and a verified nitrox card on file. With
 * `bookedAs`, the seat is held: the booking's identity is unconfirmed and it
 * was booked under that other name.
 */
async function heldSeatOnFittedNitroxDiver(
  db: AppDb,
  shopId: string,
  tripId: string,
  fullName: string,
  bookedAs: string | null,
) {
  const visitor = await bookVisitor(db, shopId, tripId, fullName);
  await recordRentalFit(db, baseFitInput(shopId, visitor.personId));
  const cert = await createCard(db, {
    kind: "nitrox",
    shopId,
    personId: visitor.personId,
    agency: "padi",
    identifier: `NX-${fullName.replace(/\s+/g, "-")}`,
  });
  if (!cert) throw new Error("cert insert failed");
  await reviewCard(db, {
    kind: "nitrox",
    reviewedByPersonId: await cardReviewerId(db, shopId),
    shopId,
    certificationId: cert.id,
    status: "verified",
  });
  if (bookedAs) {
    await db
      .update(bookings)
      .set({
        identityUnconfirmedAt: new Date("2026-09-01T12:00:00Z"),
        identityBookedAs: bookedAs,
      })
      .where(eq(bookings.id, visitor.bookingId));
  }
  return visitor;
}

describe("rentalFitByBooking", () => {
  it("keys fits by booking id for the trip's active roster", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId, personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.get(bookingId)).toMatchObject({ bcdSize: "M" });
  });

  it("maps a booking with no fit on file to null, not a missing entry", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.has(bookingId)).toBe(true);
    expect(map.get(bookingId)).toBeNull();
  });

  it("excludes canceled bookings from the map", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await cancelBooking(db, shopId, bookingId);

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.has(bookingId)).toBe(false);
  });
});
