import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { insertBooking, insertPerson, insertRoles, insertUserAccount } from "@/test/rows";
import { recordDiveParticipation } from "./dive-participation";

describePostgres("recordDiveParticipation beside a seat move", () => {
  it("says the seat is gone, never a raw key error, when the seat moves while the note is written", async () => {
    const pg = await postgresTestDb();
    const shop = await raceShop(pg.db, "Note Reef");
    const staff = await insertPerson(pg.db, shop.id, { fullName: "Crew Lead" });
    const diver = await insertPerson(pg.db, shop.id, { fullName: "Sat Out Diver" });
    await insertRoles(pg.db, staff.id, "owner");
    await insertUserAccount(pg.db, staff.id, {
      email: "crew@example.com",
      hashedPassword: "unused",
    });
    const [from, to] = await pg.db
      .insert(tripsWithDeleted)
      .values(
        [12, 13].map((day) => ({
          shopId: shop.id,
          title: `Reef ${day}`,
          startsAt: new Date(`2031-05-${day}T13:00:00Z`),
          endsAt: new Date(`2031-05-${day}T17:00:00Z`),
          capacity: 6,
          plannedDives: 2,
        })),
      )
      .returning();
    if (!from || !to) throw new Error("trips missing");
    const seat = await insertBooking(
      pg.db,
      { shopId: shop.id, tripId: from.id, personId: diver.id },
      { status: "booked" },
    );

    const move = await holdRowLock(
      pg,
      sql`update bookings set trip_id = ${to.id} where id = ${seat.id}`,
    );
    const noting = recordDiveParticipation(pg.connect(), {
      shopId: shop.id,
      tripId: from.id,
      bookingId: seat.id,
      diveNumber: 1,
      participation: "sat_out",
      recordedByPersonId: staff.id,
    });
    await waitForLockWaiters(pg.db, 1);
    await move.release();

    await expect(noting).resolves.toEqual({ ok: false, reason: "seat_not_found" });
  });
});
