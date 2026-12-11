// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issuePartySeatClaims, openMinorSeatWaiver } from "@/features/bookings/seat-claims/store";
import { fileScopedShopContext } from "@/test/db";
import { createBookingParty } from "./bookings";

/**
 * The parent's door opens only on a person this booking made, and the record
 * says so: `people.created_by_booking_id`. The rest of the parent-signs layer is in
 * `seat-claims.test.ts`.
 */
const ctx = fileScopedShopContext();

/** The person a seat is booked to. */
async function personOfSeat(db: AppDb, bookingId: string): Promise<string> {
  const [seat] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("seat missing");
  return seat.personId;
}

/** A lead parent, their declared-minor child, and an adult friend, on the seeded reef trip. */
async function familyParty() {
  const { db, shop } = ctx;
  const open = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!open) throw new Error("expected seeded trip missing");
  const outcome = await createBookingParty(db, [
    {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Dana Parent",
      email: "dana.parent@example.com",
    },
    {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Mia Child",
      minorDeclared: true,
    },
    { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Lee Friend" },
  ]);
  if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
  const [lead, mia, lee] = outcome.bookings;
  if (!lead || !mia || !lee) throw new Error("party booking incomplete");
  return { db, shop, open, lead, mia, lee };
}

/** The seeded owner, who may merge. */
async function ownerId(db: AppDb, shopId: string): Promise<string> {
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return owner.id;
}

/** A record the contact importer made: a name and nothing else. */
async function importedRecord(db: AppDb, shopId: string, fullName: string): Promise<string> {
  const [imported] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!imported) throw new Error("imported person insert failed");
  await db.insert(personRoles).values({ personId: imported.id, role: "diver" });
  return imported.id;
}

async function leadSignsFor(
  db: AppDb,
  shopId: string,
  leadBookingId: string,
  seatBookingId: string,
) {
  const seats = await issuePartySeatClaims(db, { shopId, leadBookingId });
  return {
    signForMinor: seats.find((seat) => seat.bookingId === seatBookingId)?.signForMinor,
    open: await openMinorSeatWaiver(db, { shopId, leadBookingId, seatBookingId }),
  };
}

describe("a seat's person stamped with the booking that made it (issue #2665)", () => {
  /**
   * A record the
   * contact importer made has no email, no date of birth, no booking and no
   * release, so it passed the history test. Merged onto, it is still a record
   * the shop imported, not one this booking made, and the lead signs nothing
   * for it.
   */
  it("never opens one after a merge points the seat at an imported record with no history", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const imported = await importedRecord(db, shop.id, "Mia Child");
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: await personOfSeat(db, mia.bookingId),
        survivorId: imported,
        actorPersonId: await ownerId(db, shop.id),
      }),
    ).toMatchObject({ ok: true });
    expect(await personOfSeat(db, mia.bookingId)).toBe(imported);
    expect(await leadSignsFor(db, shop.id, lead.bookingId, mia.bookingId)).toEqual({
      signForMinor: false,
      open: { ok: false },
    });
  });

  it("never opens one after an imported record is merged into the seat's own person", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const survivor = await personOfSeat(db, mia.bookingId);
    const imported = await importedRecord(db, shop.id, "Mia Child");
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: imported,
        survivorId: survivor,
        actorPersonId: await ownerId(db, shop.id),
      }),
    ).toMatchObject({ ok: true });
    const [row] = await db
      .select({ createdByBookingId: peopleWithRemoved.createdByBookingId })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, survivor));
    expect(row?.createdByBookingId).toBeNull();
    expect(await leadSignsFor(db, shop.id, lead.bookingId, mia.bookingId)).toEqual({
      signForMinor: false,
      open: { ok: false },
    });
  });

  it("stamps a name-only seat's new person with the booking that made it", async () => {
    const { db, mia } = await familyParty();
    const [row] = await db
      .select({ createdByBookingId: peopleWithRemoved.createdByBookingId })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, await personOfSeat(db, mia.bookingId)));
    expect(row?.createdByBookingId).toBe(mia.bookingId);
  });
});
