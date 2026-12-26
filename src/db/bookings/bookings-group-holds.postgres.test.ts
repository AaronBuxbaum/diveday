import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import { bookings, tripRequirements } from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import { checkInBooking } from "@/features/boarding/check-in/store";
import { nowDate } from "@/lib/time/clock";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { insertShop, insertStaff, insertTrip } from "@/test/rows";
import { createBooking, createBookingParty, expireGroupHolds } from "./bookings";

describePostgres("group hold expiry under real contention", () => {
  it("releases due holds before concurrent replacement bookings count capacity", async () => {
    const pg = await postgresTestDb();
    const now = nowDate();
    const shop = await insertShop(pg.db, {
      name: "Group race",
      slug: "group-hold-race",
      timezone: "UTC",
    });
    const trip = await insertTrip(pg.db, shop.id, {
      title: "Held departure",
      capacity: 2,
      startsAt: new Date(now.getTime() + 72 * 3_600_000),
      endsAt: new Date(now.getTime() + 76 * 3_600_000),
    });
    const party = await createBookingParty(
      pg.db,
      [
        {
          actor: "public",
          shopId: shop.id,
          tripId: trip.id,
          fullName: "Organizer",
          email: "race-organizer@example.com",
        },
        { actor: "public", shopId: shop.id, tripId: trip.id, fullName: "Companion" },
      ],
      { holdUntil: new Date(now.getTime() + 3_600_000) },
    );
    expect(party.ok).toBe(true);
    await pg.db
      .update(bookings)
      .set({ groupHoldUntil: now })
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.tripId, trip.id)));
    const gate = await holdRowLock(pg, sql`select id from trips where id = ${trip.id} for update`);
    const sweep = expireGroupHolds(pg.connect(), now);
    const contenders = [1, 2, 3].map((n) =>
      createBooking(pg.connect(), {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: `Replacement ${n}`,
      }),
    );
    await waitForLockWaiters(pg.db, 4);
    await gate.release();
    await sweep;
    const outcomes = await Promise.all(contenders);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(2);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([{ ok: false, reason: "trip_full" }]);
    const held = await pg.db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.tripId, trip.id), seatHeld));
    expect(held).toHaveLength(2);
  });

  it.each(["checked in", "marked aboard"] as const)(
    "keeps a diver %s while the sweep waited for the same departure",
    async (seen) => {
      const pg = await postgresTestDb();
      const now = nowDate();
      const shop = await insertShop(pg.db, {
        name: "Seen race",
        slug: `seen-hold-race-${seen.replace(" ", "-")}`,
        timezone: "UTC",
      });
      const trip = await insertTrip(pg.db, shop.id, {
        title: "Tied up",
        capacity: 2,
        startsAt: new Date(now.getTime() + 2 * 3_600_000),
        endsAt: new Date(now.getTime() + 6 * 3_600_000),
      });
      await pg.db
        .insert(tripRequirements)
        .values({
          shopId: shop.id,
          tripId: trip.id,
          minimumCertificationLevel: null,
          requiresWaiver: false,
        })
        .onConflictDoUpdate({
          target: tripRequirements.tripId,
          set: { minimumCertificationLevel: null, requiresWaiver: false },
        });
      const party = await createBookingParty(
        pg.db,
        ["Organizer", "Companion"].map((fullName) => ({
          actor: "public" as const,
          shopId: shop.id,
          tripId: trip.id,
          fullName,
        })),
        { holdUntil: new Date(now.getTime() + 900_000) },
      );
      const seat = party.ok ? party.bookings[0] : undefined;
      if (!seat) throw new Error("the group was not seated");
      await pg.db
        .update(bookings)
        .set({ groupHoldUntil: now })
        .where(and(eq(bookings.shopId, shop.id), eq(bookings.tripId, trip.id)));
      const staffer = await insertStaff(pg.db, shop.id, ["divemaster"]);
      const tap = { shopId: shop.id, bookingId: seat.bookingId, recordedByPersonId: staffer.id };
      const gate = await holdRowLock(
        pg,
        sql`select id from trips where id = ${trip.id} for update`,
      );
      const mark =
        seen === "checked in"
          ? checkInBooking(pg.connect(), tap)
          : recordRollCall(pg.connect(), { ...tap, tripId: trip.id, status: "boarded" });
      await waitForLockWaiters(pg.db, 1);
      const sweep = expireGroupHolds(pg.connect(), now);
      await waitForLockWaiters(pg.db, 2);
      await gate.release();
      expect(await mark).toMatchObject({ ok: true });
      expect(await sweep).toBe(1);
      const held = await pg.db
        .select({ id: bookings.id })
        .from(bookings)
        .where(and(eq(bookings.shopId, shop.id), eq(bookings.tripId, trip.id), seatHeld));
      expect(held).toEqual([{ id: seat.bookingId }]);
    },
  );
});
