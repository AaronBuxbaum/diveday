import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { pagedDiverActivity } from "@/db/platform/operations";
import { activityEvents, bookings, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { isActivityCode } from "@/lib/records/activity";
import { nowMs } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";

/**
 * The desk trail seeded **per diver** (src/db/seed/diver-trail.ts). Two
 * invariants are worth holding, and they are the same two `seed-desk-trail`
 * holds: the surface has something to show, and showing it cannot have moved
 * anything — `activity_events` is annotation, and the readiness other specs
 * assert exactly must be untouched.
 */
async function diverId(db: Awaited<ReturnType<typeof seededShopContext>>["db"], shopId: string) {
  const [row] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, "Priya Sharma")),
    );
  if (!row) throw new Error("seeded diver missing");
  return row.id;
}

describe("seeded diver trail", () => {
  it("gives the diver record's Activity panel a history rather than an empty state", async () => {
    const { db, shop } = await seededShopContext();
    const priya = await diverId(db, shop.id);

    const page = await pagedDiverActivity(db, shop.id, priya);
    expect(page.rows.map((row) => row.code)).toEqual(Array(4).fill("waiver_link_copied"));
    for (const row of page.rows) {
      // Every line names the staffer who did the work and the diver it was
      // about — the shape `recordTripActivity` writes, so the trail reads the
      // same whether a row was seeded or earned.
      expect(isActivityCode(row.code)).toBe(true);
      expect(row.params.diver).toBe("Priya Sharma");
      expect(row.params.actor).toMatch(/^\w+ \w+/);
      // Always in the past: "today at 09:00" is in the future for anyone who
      // opens the demo before the boat leaves.
      expect(row.occurredAt.getTime()).toBeLessThan(nowMs());
    }
  });

  it.each([false, true])("copies no link after a diver signed (history: %s)", async (history) => {
    const { db, shop } = await seededShopContext({ history });
    const copies = await db
      .select({ copied: activityEvents.occurredAt, signed: waiverRecords.signedAt })
      .from(activityEvents)
      .leftJoin(waiverRecords, eq(waiverRecords.personId, activityEvents.subjectPersonId))
      .where(
        and(eq(activityEvents.shopId, shop.id), eq(activityEvents.code, "waiver_link_copied")),
      );
    expect(copies.some((row) => row.signed !== null)).toBe(true);
    expect(copies.filter((row) => row.signed !== null && row.copied >= row.signed)).toEqual([]);
  });

  it("annotates without moving a single diver's readiness", async () => {
    const { db, shop } = await seededShopContext();
    const priya = await diverId(db, shop.id);
    const seats = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.personId, priya)));
    expect(seats.length).toBeGreaterThan(0);

    // The annotated seats are as ready (or as blocked) as they would be with no
    // activity line at all: nothing in the readiness pipeline reads this table,
    // and this is the assertion that keeps it that way.
    for (const seat of seats) {
      const readiness = await getBookingReadiness(db, shop.id, seat.id);
      expect(readiness).not.toBeNull();
      expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain("activity_event");
    }
  });
});
