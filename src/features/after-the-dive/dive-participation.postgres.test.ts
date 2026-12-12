import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  bookings,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { recordDiveParticipation } from "./dive-participation";

describePostgres("recordDiveParticipation beside a seat move", () => {
  it("says the seat is gone, never a raw key error, when the seat moves while the note is written", async () => {
    const pg = await postgresTestDb();
    const shop = await raceShop(pg.db, "Note Reef");
    const [staff, diver] = await pg.db
      .insert(peopleWithRemoved)
      .values([
        { shopId: shop.id, fullName: "Crew Lead" },
        { shopId: shop.id, fullName: "Sat Out Diver" },
      ])
      .returning();
    if (!staff || !diver) throw new Error("people missing");
    await pg.db.insert(personRoles).values({ personId: staff.id, role: "owner" });
    await pg.db
      .insert(userAccounts)
      .values({ personId: staff.id, email: "crew@example.com", hashedPassword: "unused" });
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
    const [seat] = await pg.db
      .insert(bookings)
      .values({
        shopId: shop.id,
        tripId: from.id,
        personId: diver.id,
        status: "booked",
        bookedAs: "diver",
        participantType: "diver",
      })
      .returning();
    if (!seat) throw new Error("seat missing");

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
