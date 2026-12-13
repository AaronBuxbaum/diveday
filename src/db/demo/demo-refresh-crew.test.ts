import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { staffShifts, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { AT_SEA_DAY_TITLE, AT_SEA_DUSK_TITLE } from "@/db/seed/boat-at-sea";
import { demoTodayDepartureStart } from "@/db/seed/clock";
import { DEMO_COMPLETED_TRIP_TITLE } from "@/db/seed/more-trip-defs";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { ensureDemoSailsToday } from "./demo-refresh";

const historyCtx = fileScopedShopContext({ history: true });

async function pushTheBoardLater(db: AppDb, shopId: string, days: number): Promise<void> {
  const shift = sql.raw(`interval '${days} days'`);
  await db
    .update(tripsWithDeleted)
    .set({
      startsAt: sql`${tripsWithDeleted.startsAt} + ${shift}`,
      endsAt: sql`${tripsWithDeleted.endsAt} + ${shift}`,
    })
    .where(and(eq(tripsWithDeleted.shopId, shopId), gte(tripsWithDeleted.startsAt, nowDate())));

  // The close-out fixture is an ended departure on today's calendar day, and
  // the boat at sea sailed earlier today. Move both out of the way for tests
  // whose premise is an empty day; production refresh still treats a boat
  // that sailed today as a real boat.
  await db
    .update(tripsWithDeleted)
    .set({
      startsAt: sql`${tripsWithDeleted.startsAt} - interval '1 day'`,
      endsAt: sql`${tripsWithDeleted.endsAt} - interval '1 day'`,
    })
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        inArray(tripsWithDeleted.title, [
          DEMO_COMPLETED_TRIP_TITLE,
          AT_SEA_DAY_TITLE,
          AT_SEA_DUSK_TITLE,
        ]),
      ),
    );
}

/** Just the departures still ahead — the pool the today nudge picks from. */
async function upcoming(db: AppDb, shopId: string) {
  return db
    .select({
      id: tripsWithDeleted.id,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
    })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        gte(tripsWithDeleted.startsAt, nowDate()),
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt));
}

it("preserves a crew member's day off and clears stale acknowledgements when a demo departure moves", async () => {
  const { db, shop } = historyCtx;
  const { crewAvailabilityBlocks, crewAwayAcknowledgements } = await import("@/db/schema");
  const { calendarDateInTimezone, shiftCalendarDate } = await import("@/lib/time/calendar-date");
  await pushTheBoardLater(db, shop.id, 4);
  const [candidate] = await upcoming(db, shop.id);
  const [crew] = await db
    .select()
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, candidate.id));
  if (!crew) throw new Error("demo candidate crew missing");
  const tomorrow = new Date(nowDate().getTime() + DAY_MS);
  const day = calendarDateInTimezone(tomorrow, shop.timezone);
  const [block] = await db
    .insert(crewAvailabilityBlocks)
    .values({
      shopId: shop.id,
      personId: crew.personId,
      startsOn: shiftCalendarDate(day, -1),
      endsOn: shiftCalendarDate(day, 1),
      note: "Keeper test",
      createdByPersonId: crew.personId,
    })
    .returning();
  const [ack] = await db
    .insert(crewAwayAcknowledgements)
    .values({
      shopId: shop.id,
      tripId: candidate.id,
      personId: crew.personId,
      acknowledgedByPersonId: crew.personId,
    })
    .returning();
  await db
    .delete(staffShifts)
    .where(and(eq(staffShifts.shopId, shop.id), eq(staffShifts.personId, crew.personId)));
  const startsAt = demoTodayDepartureStart(tomorrow, shop.timezone);
  await db.insert(staffShifts).values({
    shopId: shop.id,
    personId: crew.personId,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 60 * 60_000),
    note: "Staff-entered shift",
    createdByPersonId: crew.personId,
  });
  const shiftsBefore = await db
    .select()
    .from(staffShifts)
    .where(and(eq(staffShifts.shopId, shop.id), eq(staffShifts.personId, crew.personId)));
  expect(await ensureDemoSailsToday(db, shop.id, shop.timezone, tomorrow)).toBe("moved");
  const blocks = await db
    .select()
    .from(crewAvailabilityBlocks)
    .where(
      and(
        eq(crewAvailabilityBlocks.shopId, shop.id),
        eq(crewAvailabilityBlocks.personId, crew.personId),
        eq(crewAvailabilityBlocks.note, "Keeper test"),
      ),
    );
  expect(blocks).toEqual([block]);
  expect(
    await db
      .select()
      .from(staffShifts)
      .where(and(eq(staffShifts.shopId, shop.id), eq(staffShifts.personId, crew.personId))),
  ).toEqual(shiftsBefore);
  const [cleared] = await db
    .select()
    .from(crewAwayAcknowledgements)
    .where(eq(crewAwayAcknowledgements.id, ack.id));
  expect(cleared.deletedAt).not.toBeNull();
});
