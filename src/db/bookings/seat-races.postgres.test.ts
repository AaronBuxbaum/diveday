import { and, count, eq, notInArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import {
  cancelBooking,
  createBooking,
  moveBooking,
  restoreBooking,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { activityEvents, bookings, tripRequirements } from "@/db/schema";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";

type Boat = "reef" | "wreck";
type Diver = "ana" | "ben" | "cleo";
type Seat = { on: Boat; status: "booked" | "cancelled" };
type World = {
  shopId: string;
  staffId: string;
  trips: Record<Boat, string>;
  people: Record<Diver, string>;
  seats: Partial<Record<Diver, string>>;
};

const PLACES = 1;
const MINUTE = 60_000;

const harbour =
  (seated: Partial<Record<Diver, Seat>>, startsInMs = 24 * HOUR_MS) =>
  async (db: AppDb): Promise<World> => {
    const shop = await raceShop(db);
    const staff = await insertStaff(db, shop.id, ["owner"]);
    const boat = async (title: string, requiresWaiver: boolean) => {
      const startsAt = new Date(nowMs() + startsInMs);
      const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
      const trip = await insertTrip(db, shop.id, { title, startsAt, endsAt, capacity: PLACES });
      await db.insert(tripRequirements).values({
        shopId: shop.id,
        tripId: trip.id,
        requiresWaiver,
        requiresPayment: false,
      });
      return trip.id;
    };
    const diver = async (name: Diver) => {
      const person = await insertPerson(db, shop.id, {
        fullName: name,
        email: `${name}@example.com`,
      });
      return person.id;
    };
    const trips = { reef: await boat("Reef", true), wreck: await boat("Wreck", false) };
    const people = { ana: await diver("ana"), ben: await diver("ben"), cleo: await diver("cleo") };
    const seats: World["seats"] = {};
    for (const name of ["ana", "ben", "cleo"] as const) {
      const seat = seated[name];
      if (!seat) continue;
      const row = await insertBooking(
        db,
        { shopId: shop.id, tripId: trips[seat.on], personId: people[name] },
        { status: seat.status },
      );
      seats[name] = row.id;
    }
    return { shopId: shop.id, staffId: staff.id, trips, people, seats };
  };

const seatOf = (world: World, diver: Diver) => {
  const id = world.seats[diver];
  if (!id) throw new Error(`${diver} has no seat in this world`);
  return id;
};
const sell = (diver: Diver, on: Boat) => (db: AppDb, world: World) =>
  createBooking(db, {
    actor: "staff",
    shopId: world.shopId,
    tripId: world.trips[on],
    personId: world.people[diver],
  });
const undo = (diver: Diver) => (db: AppDb, world: World) =>
  restoreBooking(db, world.shopId, seatOf(world, diver), { actorPersonId: world.staffId });
const remove = (diver: Diver) => (db: AppDb, world: World) =>
  cancelBooking(db, world.shopId, seatOf(world, diver));
const giveUp = (diver: Diver) => (db: AppDb, world: World) =>
  selfCancelBooking(db, { shopId: world.shopId, bookingId: seatOf(world, diver) });
const move = (diver: Diver, from: Boat, to: Boat) => (db: AppDb, world: World) =>
  moveBooking(db, {
    shopId: world.shopId,
    fromTripId: world.trips[from],
    toTripId: world.trips[to],
    bookingId: seatOf(world, diver),
  });
const board = (diver: Diver, on: Boat) => (db: AppDb, world: World) =>
  recordRollCall(db, {
    shopId: world.shopId,
    tripId: world.trips[on],
    bookingId: seatOf(world, diver),
    recordedByPersonId: world.staffId,
    status: "boarded",
  });

const noShow = (diver: Diver) => (db: AppDb, world: World) =>
  markBookingNoShow(db, {
    shopId: world.shopId,
    bookingId: seatOf(world, diver),
    recordedByPersonId: world.staffId,
  });

async function oversold(db: AppDb, world: World): Promise<string | null> {
  const held = await db
    .select({ tripId: bookings.tripId, seats: count() })
    .from(bookings)
    .where(
      and(eq(bookings.shopId, world.shopId), notInArray(bookings.status, ["cancelled", "no_show"])),
    )
    .groupBy(bookings.tripId);
  const over = held.find((row) => row.seats > PLACES);
  if (!over) return null;
  const boat = over.tripId === world.trips.reef ? "reef" : "wreck";
  return `the ${boat} boat has ${PLACES} place and holds ${over.seats}`;
}

const LOCKS_CROSSING_A_MOVE = "try to move Ben, already removed, to the reef";
const landed = (answer: unknown) =>
  answer === "restored" ||
  (typeof answer === "object" && answer !== null && "ok" in answer && answer.ok === true);

const DOORS = {
  "sell the wreck to Cleo": sell("cleo", "wreck"),
  "sell the reef to Cleo": sell("cleo", "reef"),
  "undo Ben's removal": undo("ben"),
  "remove Ana": remove("ana"),
  "Ana cancels": giveUp("ana"),
  "move Ana to the wreck": move("ana", "reef", "wreck"),
  [LOCKS_CROSSING_A_MOVE]: move("ben", "wreck", "reef"),
  "Ana is a no-show": noShow("ana"),
  "the desk turns Ana away": (db: AppDb, world: World) =>
    turnBookingAway(db, {
      shopId: world.shopId,
      bookingId: seatOf(world, "ana"),
      reason: "waiver",
      recordedByPersonId: world.staffId,
    }),
} satisfies Record<string, (db: AppDb, world: World) => Promise<unknown>>;

describePostgres("seat sales, each interrupted before every database statement", () => {
  it("never puts an undone removal on a boat that filled meanwhile", async () => {
    const walk = await interruptAtEveryStatement(await postgresTestDb(), {
      makeWorld: harbour({ ana: { on: "reef", status: "cancelled" } }),
      paused: undo("ana"),
      meanwhile: [undo("ana"), move("ana", "reef", "wreck"), giveUp("ana"), sell("ben", "wreck")],
      check: oversold,
    });
    expect(walk.broken).toEqual([]);
    expect(walk.waited).toBeGreaterThan(0);
  });

  it("answers one of two taps on Undo, not both", async () => {
    const walk = await interruptAtEveryStatement(await postgresTestDb(), {
      makeWorld: harbour({ ana: { on: "reef", status: "cancelled" } }),
      paused: undo("ana"),
      meanwhile: [undo("ana")],
      check: async (db, world, answers) => {
        const said = [answers.paused, ...answers.meanwhile].filter((one) => one === "restored");
        const lines = await db.$count(
          activityEvents,
          and(eq(activityEvents.shopId, world.shopId), eq(activityEvents.code, "booking_restored")),
        );
        return said.length === 1 && lines === 1
          ? null
          : `${said.length} answers and ${lines} trail lines say restored`;
      },
    });
    expect(walk.broken).toEqual([]);
  });

  it("never takes a boarded diver off the boat they were moved to", async () => {
    const walk = await interruptAtEveryStatement(await postgresTestDb(), {
      makeWorld: harbour({ ana: { on: "reef", status: "booked" } }, -10 * MINUTE),
      paused: remove("ana"),
      meanwhile: [move("ana", "reef", "wreck"), board("ana", "wreck")],
      check: async (db, world, answers) => {
        const [seat] = await db.select().from(bookings).where(eq(bookings.shopId, world.shopId));
        const boarded = JSON.stringify(answers.meanwhile[1]).includes('"ok":true');
        return boarded && seat.status === "cancelled" ? "boarded and removed" : null;
      },
    });
    expect(walk.broken).toEqual([]);
  });

  it.each(Object.keys(DOORS))(
    "%s, with every other door used in the middle of it",
    async (name) => {
      const pg = await postgresTestDb();
      const paused = new Map(Object.entries(DOORS)).get(name);
      if (!paused) throw new Error(`no door ${name}`);
      const broken: string[] = [];
      let waited = 0;
      let everLanded = false;
      for (const [other, meanwhile] of Object.entries(DOORS)) {
        const walk = await interruptAtEveryStatement(pg, {
          makeWorld: harbour(
            { ana: { on: "reef", status: "booked" }, ben: { on: "wreck", status: "cancelled" } },
            -10 * MINUTE,
          ),
          paused,
          meanwhile: [meanwhile],
          check: (db, world, answers) => {
            everLanded ||= landed(answers.paused);
            return oversold(db, world);
          },
        });
        broken.push(...walk.broken.map((line) => `${other}, ${line}`));
        waited += walk.waited;
      }
      expect(broken).toEqual([]);
      expect(waited).toBeGreaterThan(0);
      expect(everLanded).toBe(name !== LOCKS_CROSSING_A_MOVE);
    },
  );
});
