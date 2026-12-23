import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, diveParticipationNotes } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext({ history: true });

const anotherTrip = (table: string) =>
  sql.raw(`(select trips.id from trips
    where trips.shop_id = ${table}.shop_id and trips.id <> ${table}.trip_id
    order by trips.id limit 1)`);

async function noteOnASeat() {
  const [seat] = await ctx.db
    .select()
    .from(bookings)
    .where(and(eq(bookings.shopId, ctx.shop.id), eq(bookings.status, "booked")))
    .limit(1);
  if (!seat) throw new Error("the history seed holds no booked seat");
  await ctx.db.insert(diveParticipationNotes).values({
    shopId: ctx.shop.id,
    tripId: seat.tripId,
    bookingId: seat.id,
    diveNumber: 1,
    participation: "sat_out",
    recordedByPersonId: seat.personId,
  });
}

describe("a dive-day row names a seat on its own trip", () => {
  for (const table of ["roll_call_events", "dive_participation_notes", "buddy_team_members"]) {
    it(`refuses a ${table} row whose seat is on another trip`, async () => {
      if (table === "dive_participation_notes") await noteOnASeat();
      const seated = await ctx.db.execute<Record<string, unknown>>(
        sql`select 1 from ${sql.raw(table)} where shop_id = ${ctx.shop.id} and booking_id is not null`,
      );
      expect(seated.rows.length).toBeGreaterThan(0);
      await refusedBy(
        ctx.db,
        `${table}_booking_on_trip_fk`,
        sql`update ${sql.raw(table)} set trip_id = ${anotherTrip(table)}
          where id = (select id from ${sql.raw(table)}
            where shop_id = ${ctx.shop.id} and booking_id is not null order by id limit 1)`,
      );
    });
  }
});
