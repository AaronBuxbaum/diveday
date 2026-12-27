import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBooking, moveBooking, restoreBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { record } from "@/test/narrow";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import { cancelDeparturesBelowMinimum, reinstateTrip } from "./trips-minimum";
import { setTripStatus } from "./trips-record-status";
import { moveTrip } from "./trips-schedule";

const DAY_MS = 24 * HOUR_MS;
const MINIMUM = 2;
let slot = 0;

async function shortByOne(db: AppDb) {
  slot += 1;
  const now = new Date(nowMs() + slot * 3 * DAY_MS);
  const shop = await raceShop(db, "Sweep Race");
  const staff = await insertStaff(db, shop.id, ["owner"]);
  const trip = (title: string, minimumBookings: number | null) =>
    insertTrip(db, shop.id, {
      title,
      startsAt: new Date(now.getTime() + DAY_MS),
      minimumBookings,
      minimumDecisionHours: minimumBookings && 48,
    });
  const short = await trip("Reef", MINIMUM);
  const other = await trip("Wreck", null);
  const diver = async (fullName: string) => (await insertPerson(db, shop.id, { fullName })).id;
  const seat = async (name: string, tripId: string, status: "booked" | "cancelled") =>
    insertBooking(db, { shopId: shop.id, tripId, personId: await diver(name) }, { status });
  await seat("Ana", short.id, "booked");
  const ben = await seat("Ben", short.id, "cancelled");
  const cleo = await seat("Cleo", other.id, "booked");
  return {
    now,
    shopId: shop.id,
    staffId: staff.id,
    tripId: short.id,
    otherTripId: other.id,
    dev: await diver("Dev"),
    ben: ben.id,
    cleo: cleo.id,
  };
}
type World = Awaited<ReturnType<typeof shortByOne>>;

const sweep = (db: AppDb, w: World) => cancelDeparturesBelowMinimum(db, { now: w.now });

const sweptIt = (answer: unknown, w: World) =>
  JSON.stringify(record(answer).cancelled).includes(w.tripId);

const fills: Record<string, (db: AppDb, w: World) => Promise<boolean>> = {
  "a new booking": async (db, w) =>
    (
      await createBooking(db, {
        actor: "staff",
        shopId: w.shopId,
        tripId: w.tripId,
        personId: w.dev,
      })
    ).ok,
  "a seat staff put back": async (db, w) =>
    (await restoreBooking(db, w.shopId, w.ben)) === "restored",
  "a seat staff move in": async (db, w) =>
    (
      await moveBooking(db, {
        shopId: w.shopId,
        fromTripId: w.otherTripId,
        toTripId: w.tripId,
        bookingId: w.cleo,
      })
    ).ok,
};

async function standing(db: AppDb, w: World) {
  const [trip] = await db
    .select({ status: tripsWithDeleted.status, startsAt: tripsWithDeleted.startsAt })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.id, w.tripId));
  if (!trip) throw new Error("the departure is gone");
  const seats = await db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.tripId, w.tripId));
  return { ...trip, held: seats.filter((seat) => seat.status !== "cancelled").length };
}

describePostgres("the minimum-seats sweep under every interleaving", () => {
  it.each(
    Object.entries(fills).flatMap(([name, fill]) => [
      { name, fill, paused: "the sweep" as const },
      { name, fill, paused: "the desk" as const },
    ]),
  )("never calls off a departure that $name just saved, stopping $paused", async (order) => {
    const pg = await postgresTestDb();
    const seen = new Set<string>();
    const stopsSweep = order.paused === "the sweep";
    const walk = await interruptAtEveryStatement<World>(pg, {
      makeWorld: shortByOne,
      paused: stopsSweep ? sweep : order.fill,
      meanwhile: [stopsSweep ? order.fill : sweep],
      check: async (db, w, { paused, meanwhile }) => {
        const swept = sweptIt(stopsSweep ? paused : meanwhile[0], w);
        const filled = (stopsSweep ? meanwhile[0] : paused) === true;
        if (swept) seen.add("swept");
        if (filled) seen.add("filled");
        const { held, status } = await standing(db, w);
        if (swept !== (status === "cancelled")) return `swept ${swept}, but it is ${status}`;
        if (swept && filled) return `called off with ${held} seats, one of them just sold`;
        return null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...seen].sort()).toEqual(["filled", "swept"]);
  });

  it("never calls off a departure staff just slid past its decision moment", async () => {
    const pg = await postgresTestDb();
    const seen = new Set<string>();
    const walk = await interruptAtEveryStatement<World>(pg, {
      makeWorld: shortByOne,
      paused: sweep,
      meanwhile: [
        async (db, w) =>
          (await moveTrip(db, w.shopId, w.tripId, new Date(w.now.getTime() + 2.5 * DAY_MS))).ok,
      ],
      check: async (db, w, { paused, meanwhile }) => {
        const swept = sweptIt(paused, w);
        if (swept) seen.add("swept");
        if (meanwhile[0] === true) seen.add("slid");
        const { startsAt } = await standing(db, w);
        const due = startsAt.getTime() - 2 * DAY_MS <= w.now.getTime();
        return swept && !due ? "called off before its new decision moment" : null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...seen].sort()).toEqual(["slid", "swept"]);
  });

  it("never calls off a departure staff called off and put back", async () => {
    const pg = await postgresTestDb();
    const seen = new Set<string>();
    const walk = await interruptAtEveryStatement<World>(pg, {
      makeWorld: shortByOne,
      paused: sweep,
      meanwhile: [
        (db, w) => setTripStatus(db, { ...w, status: "cancelled" }),
        async (db, w) => (await reinstateTrip(db, { ...w, actorPersonId: w.staffId })).ok,
      ],
      check: async (db, w, { paused, meanwhile }) => {
        if (sweptIt(paused, w)) seen.add("swept");
        if (meanwhile[1] === true) seen.add("back on");
        const { status } = await standing(db, w);
        return status === "scheduled" ? null : "called off after staff put it back";
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...seen].sort()).toEqual(["back on", "swept"]);
  });
});
