import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripScheduleDays, tripStageEvents, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { returnedTrip } from "@/test/substrate-fixtures/db/roll-call-test-fixtures";
import {
  dockBoardLink,
  makeDockBoardLink,
  openDockBoard,
  readDockBoard,
  turnOffDockBoard,
} from "./store";

const ctx = fileScopedShopContext();

async function staffId() {
  const [staff] = await listStaff(ctx.db, ctx.shop.id);
  if (!staff) throw new Error("seed staff missing");
  return staff.person.id;
}

describe("the board link", () => {
  it("opens the shop it was made for, and a new link turns the last one off", async () => {
    const now = nowDate();
    const personId = await staffId();
    const first = await makeDockBoardLink(ctx.db, { shopId: ctx.shop.id, personId, now });
    expect(await openDockBoard(ctx.db, { token: first, now })).toBe(ctx.shop.id);
    expect((await dockBoardLink(ctx.db, { shopId: ctx.shop.id, now }))?.lastAccessedAt).toEqual(
      now,
    );
    const second = await makeDockBoardLink(ctx.db, { shopId: ctx.shop.id, personId, now });
    expect(await openDockBoard(ctx.db, { token: first, now })).toBeNull();
    expect(await openDockBoard(ctx.db, { token: second, now })).toBe(ctx.shop.id);
  });

  it("opens nothing once turned off, and nothing for a made-up token", async () => {
    const now = nowDate();
    const token = await makeDockBoardLink(ctx.db, {
      shopId: ctx.shop.id,
      personId: await staffId(),
      now,
    });
    await turnOffDockBoard(ctx.db, { shopId: ctx.shop.id });
    expect(await openDockBoard(ctx.db, { token, now })).toBeNull();
    expect(await dockBoardLink(ctx.db, { shopId: ctx.shop.id, now })).toBeNull();
    expect(await openDockBoard(ctx.db, { token: "not-a-token", now })).toBeNull();
  });
});

describe("readDockBoard", () => {
  it("names each diver on a departure ahead by first name and initial, with one mark", async () => {
    const made = await returnedTrip(ctx.db, ctx.shop.id, {
      endedHoursAgo: -6,
      divers: 3,
      title: "Board fixture two-tank",
    });
    const board = await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() });
    const departure = board?.departures.find((trip) => trip.id === made.trip.id);
    expect(departure?.stage).toBe("scheduled");
    expect(departure?.people).toHaveLength(3);
    for (const person of departure?.people ?? []) {
      expect(person.name).toMatch(/^\S+( \S\.)?$/);
      expect(["ready", "see_desk"]).toContain(person.mark);
    }
    expect((departure?.ready ?? 0) + (departure?.seeDesk ?? 0)).toBe(3);
  });

  it("leaves off a seat that did not come, and names nobody once a departure is cancelled", async () => {
    const made = await returnedTrip(ctx.db, ctx.shop.id, {
      endedHoursAgo: -6,
      divers: 2,
      title: "Board fixture cancelled",
    });
    await ctx.db
      .update(bookings)
      .set({ status: "no_show" })
      .where(eq(bookings.id, made.bookingIds[0] as string));
    let board = await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() });
    expect(board?.departures.find((trip) => trip.id === made.trip.id)?.people).toHaveLength(1);
    await ctx.db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, made.trip.id));
    board = await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() });
    const departure = board?.departures.find((trip) => trip.id === made.trip.id);
    expect(departure?.stage).toBe("cancelled");
    expect(departure?.people).toEqual([]);
  });

  it("takes a departure off the wall an hour after it is home", async () => {
    const made = await returnedTrip(ctx.db, ctx.shop.id, { endedHoursAgo: 2, divers: 1 });
    const board = await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() });
    expect(board?.departures.some((trip) => trip.id === made.trip.id)).toBe(false);
  });

  it("keeps names under a weather hold, and says out only once the crew taps it", async () => {
    const made = await returnedTrip(ctx.db, ctx.shop.id, {
      endedHoursAgo: -6,
      divers: 2,
      title: "Board fixture held",
    });
    await ctx.db
      .update(tripsWithDeleted)
      .set({ conditionsHold: true })
      .where(eq(tripsWithDeleted.id, made.trip.id));
    let departure = (
      await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() })
    )?.departures.find((trip) => trip.id === made.trip.id);
    expect(departure?.stage).toBe("held");
    expect(departure?.people).toHaveLength(2);
    await ctx.db
      .update(tripsWithDeleted)
      .set({ conditionsHold: false })
      .where(eq(tripsWithDeleted.id, made.trip.id));
    await ctx.db.insert(tripStageEvents).values({
      shopId: ctx.shop.id,
      tripId: made.trip.id,
      stage: "underway",
      recordedByPersonId: await staffId(),
      recordedAt: nowDate(),
    });
    departure = (
      await readDockBoard(ctx.db, { shopId: ctx.shop.id, now: nowDate() })
    )?.departures.find((trip) => trip.id === made.trip.id);
    expect(departure?.stage).toBe("out");
    expect(departure?.people).toEqual([]);
  });

  it("lists day two of a course that began on an earlier day, at today's meeting time", async () => {
    const now = nowDate();
    const today = shopDayBounds(now, ctx.shop.timezone);
    const dayTwoStart = new Date(Math.max(today.from.getTime(), now.getTime() + 2 * HOUR_MS));
    if (dayTwoStart.getTime() + 3 * HOUR_MS > today.to.getTime()) return;
    const dayOneStart = new Date(dayTwoStart.getTime() - 24 * HOUR_MS);
    const [course] = await ctx.db
      .insert(tripsWithDeleted)
      .values({
        shopId: ctx.shop.id,
        title: "Board fixture course",
        startsAt: dayOneStart,
        endsAt: new Date(dayTwoStart.getTime() + 3 * HOUR_MS),
        capacity: 6,
        plannedDives: 2,
        priceCents: 30000,
      })
      .returning();
    if (!course) throw new Error("fixture insert returned no row");
    await ctx.db.insert(tripScheduleDays).values([
      {
        tripId: course.id,
        dayNumber: 1,
        startsAt: dayOneStart,
        endsAt: new Date(dayOneStart.getTime() + 3 * HOUR_MS),
      },
      {
        tripId: course.id,
        dayNumber: 2,
        startsAt: dayTwoStart,
        endsAt: new Date(dayTwoStart.getTime() + 3 * HOUR_MS),
      },
    ]);
    const departure = (await readDockBoard(ctx.db, { shopId: ctx.shop.id, now }))?.departures.find(
      (trip) => trip.id === course.id,
    );
    expect(departure?.stage).toBe("scheduled");
    expect(departure?.startsAt).toEqual(dayTwoStart);
  });
});
