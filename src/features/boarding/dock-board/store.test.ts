import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, trips } from "@/db/schema";
import { listStaff } from "@/db/trips";
import { nowDate } from "@/lib/clock";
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
    expect(departure?.stage).toBe("ahead");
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
    await ctx.db.update(trips).set({ status: "cancelled" }).where(eq(trips.id, made.trip.id));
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
});
