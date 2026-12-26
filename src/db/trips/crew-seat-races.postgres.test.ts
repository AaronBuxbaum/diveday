import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  createBooking,
  moveBooking,
  restoreBooking,
  setBookingParticipantType,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  boats,
  bookings,
  tripAssignments,
  tripRequirements,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { createBoat, editBoatWithinCertificate } from "@/features/crew-and-boats/boats/store";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { describePostgres, type PostgresTestDatabase, postgresTestDb } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import {
  insertBooking,
  insertCourse,
  insertPerson,
  insertStaff,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { changeTripCrewOutcome, moveTripCrewMember, setTripCrew } from "./trips-crew";
import { editTripSection } from "./trips-record";
import { setTripParticipantTerms } from "./trips-record-status";

const SEAT_GRANT_GUARD = `
create or replace function refuse_an_oversold_grant() returns trigger language plpgsql as $$
declare
  t record;
  held int; divers int; crew int; hull int; cert int; instructors int; assistants int;
begin
  if new.status <> 'booked' then return null; end if;
  if tg_op = 'UPDATE' and old.status = 'booked' and old.trip_id = new.trip_id
     and old.participant_type = new.participant_type then return null; end if;
  select * into t from trips where id = new.trip_id;
  select count(*), count(*) filter (where participant_type = 'diver') into held, divers
    from bookings where trip_id = t.id and status = 'booked';
  select count(*) into crew from trip_assignments where trip_id = t.id;
  select capacity, certified_passengers into hull, cert from boats where id = t.boat_id;
  if held > least(t.capacity, coalesce(cert, t.capacity), coalesce(hull - crew, t.capacity)) then
    raise exception 'oversold: % seats, % crew', held, crew;
  end if;
  if new.participant_type = 'diver' and divers > coalesce(t.diver_capacity, t.capacity) then
    raise exception 'diver limit passed: % divers', divers;
  end if;
  if t.course_id is not null then
    select count(*) filter (where r.role = 'instructor'), count(*) filter (where r.role = 'divemaster')
      into instructors, assistants
      from trip_assignments a join person_roles r on r.person_id = a.person_id
      where a.trip_id = t.id;
    if divers > instructors * 4 + least(assistants, instructors * 2) * 2 then
      raise exception 'over ratio: % students, % instructors', divers, instructors;
    end if;
  end if;
  return null;
end $$;
create constraint trigger seat_grant_guard after insert or update on bookings
  deferrable initially deferred for each row execute function refuse_an_oversold_grant();
`;

type Boat = "one" | "two";
type Departure = "reef" | "wreck";
type Diver = "ana" | "ben" | "cleo" | "dev" | "eve";
type Crew = "cap" | "mate" | "ines" | "ivo";
type World = {
  shopId: string;
  staffId: string;
  boats: Record<Boat, string>;
  trips: Record<Departure, string>;
  people: Record<Diver, string>;
  crew: Record<Crew, string>;
  seats: Partial<Record<Diver, string>>;
};

type Shape = {
  capacity?: number;
  hull?: number;
  course?: boolean;
  aboard?: readonly Crew[];
  ashore?: readonly Crew[];
  seats?: Partial<
    Record<Diver, { on: Departure; type?: "diver" | "snorkeler"; status?: "booked" | "cancelled" }>
  >;
};

async function guardedDb(): Promise<PostgresTestDatabase> {
  const pg = await postgresTestDb();
  await pg.db.execute(sql.raw(SEAT_GRANT_GUARD));
  return pg;
}

const harbour =
  (shape: Shape) =>
  async (db: AppDb): Promise<World> => {
    const shop = await raceShop(db);
    const staff = await insertStaff(db, shop.id, ["owner"]);
    const boat = async (name: string) => {
      const row = await createBoat(db, { shopId: shop.id, name, capacity: shape.hull ?? 8 });
      return row.id;
    };
    const hulls = { one: await boat("One"), two: await boat("Two") };
    let courseId: string | null = null;
    if (shape.course) {
      const course = await insertCourse(db, {
        shopId: shop.id,
        title: "Discover Scuba",
        agency: "padi",
        isIntroCourse: true,
      });
      courseId = course.id;
    }
    const departure = async (title: string, inDays: number) => {
      const startsAt = new Date(nowMs() + inDays * 24 * HOUR_MS);
      const trip = await insertTrip(db, shop.id, {
        title,
        startsAt,
        capacity: shape.capacity ?? 4,
        boatId: hulls.one,
        courseId,
      });
      await db.insert(tripRequirements).values({
        shopId: shop.id,
        tripId: trip.id,
        requiresWaiver: false,
        requiresPayment: false,
      });
      return trip.id;
    };
    const departures = { reef: await departure("Reef", 1), wreck: await departure("Wreck", 3) };
    const diver = async (name: Diver) => {
      const person = await insertPerson(db, shop.id, {
        fullName: name,
        email: `${name}@example.com`,
      });
      return person.id;
    };
    const people = {
      ana: await diver("ana"),
      ben: await diver("ben"),
      cleo: await diver("cleo"),
      dev: await diver("dev"),
      eve: await diver("eve"),
    };
    const hand = async (name: string, role: "captain" | "divemaster" | "instructor") => {
      const person = await insertStaff(db, shop.id, [role], {
        fullName: name,
        email: `${name}@example.com`,
        account: null,
      });
      return person.id;
    };
    const crew = {
      cap: await hand("cap", "captain"),
      mate: await hand("mate", "divemaster"),
      ines: await hand("ines", "instructor"),
      ivo: await hand("ivo", "instructor"),
    };
    for (const name of shape.aboard ?? []) {
      await insertTripAssignment(db, {
        shopId: shop.id,
        tripId: departures.reef,
        personId: crew[name],
      });
    }
    for (const name of shape.ashore ?? []) {
      await insertTripAssignment(db, {
        shopId: shop.id,
        tripId: departures.wreck,
        personId: crew[name],
      });
    }
    const seats: World["seats"] = {};
    for (const name of ["ana", "ben", "cleo", "dev", "eve"] as const) {
      const seat = shape.seats?.[name];
      if (!seat) continue;
      const row = await insertBooking(
        db,
        { shopId: shop.id, tripId: departures[seat.on], personId: people[name] },
        {
          status: seat.status ?? "booked",
          participantType: seat.type ?? "diver",
          bookedAs: seat.type ?? "diver",
        },
      );
      seats[name] = row.id;
    }
    return {
      shopId: shop.id,
      staffId: staff.id,
      boats: hulls,
      trips: departures,
      people,
      crew,
      seats,
    };
  };

type Op = (db: AppDb, world: World) => Promise<unknown>;

const seatOf = (world: World, diver: Diver) => {
  const id = world.seats[diver];
  if (!id) throw new Error(`${diver} has no seat in this world`);
  return id;
};
const sell =
  (diver: Diver, type: "diver" | "snorkeler" = "diver"): Op =>
  (db, world) =>
    createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.trips.reef,
      personId: world.people[diver],
      participantType: type,
    });
const bringAcross =
  (diver: Diver): Op =>
  (db, world) =>
    moveBooking(db, {
      shopId: world.shopId,
      fromTripId: world.trips.wreck,
      toTripId: world.trips.reef,
      bookingId: seatOf(world, diver),
    });
const undo =
  (diver: Diver): Op =>
  (db, world) =>
    restoreBooking(db, world.shopId, seatOf(world, diver), { actorPersonId: world.staffId });
const assign =
  (name: Crew): Op =>
  (db, world) =>
    changeTripCrewOutcome(db, world.shopId, world.trips.reef, {
      operation: "assign",
      personId: world.crew[name],
    });
const unassign =
  (name: Crew): Op =>
  (db, world) =>
    changeTripCrewOutcome(db, world.shopId, world.trips.reef, {
      operation: "unassign",
      personId: world.crew[name],
    });
const crewIs =
  (...names: Crew[]): Op =>
  (db, world) =>
    setTripCrew(
      db,
      world.shopId,
      world.trips.reef,
      names.map((name) => world.crew[name]),
    );
const crewAcross =
  (name: Crew): Op =>
  (db, world) =>
    moveTripCrewMember(db, world.shopId, {
      personId: world.crew[name],
      fromTripId: world.trips.wreck,
      toTripId: world.trips.reef,
    });
const crewAway =
  (name: Crew): Op =>
  (db, world) =>
    moveTripCrewMember(db, world.shopId, {
      personId: world.crew[name],
      fromTripId: world.trips.reef,
      toTripId: world.trips.wreck,
    });
const seatsSetTo =
  (capacity: number): Op =>
  (db, world) =>
    editTripSection(db, world.shopId, world.trips.reef, { capacity });
const swapToBoatTwo: Op = (db, world) =>
  editTripSection(db, world.shopId, world.trips.reef, { boatId: world.boats.two });
const certifyBoatTwo =
  (certifiedPassengers: number): Op =>
  (db, world) =>
    editBoatWithinCertificate(db, {
      shopId: world.shopId,
      boatId: world.boats.two,
      name: "Two",
      capacity: 8,
      description: null,
      papers: {
        certifiedPassengers,
        certifiedTotalPersons: null,
        coiExpiresOn: null,
        inspectionDueOn: null,
        registrationExpiresOn: null,
        insuranceExpiresOn: null,
      },
      timeZone: "UTC",
    });
const diverSeats =
  (diverCapacity: number): Op =>
  (db, world) =>
    setTripParticipantTerms(db, world.shopId, world.trips.reef, {
      snorkelerPriceCents: null,
      riderPriceCents: null,
      diverCapacity,
    });
const takeThePlunge =
  (diver: Diver): Op =>
  (db, world) =>
    setBookingParticipantType(db, {
      shopId: world.shopId,
      tripId: world.trips.reef,
      bookingId: seatOf(world, diver),
      to: "diver",
      actorPersonId: world.staffId,
    });

async function departureBroken(db: AppDb, world: World): Promise<string | null> {
  const [trip] = await db
    .select({
      capacity: tripsWithDeleted.capacity,
      diverCapacity: tripsWithDeleted.diverCapacity,
      certificate: boats.certifiedPassengers,
    })
    .from(tripsWithDeleted)
    .leftJoin(boats, eq(boats.id, tripsWithDeleted.boatId))
    .where(
      and(eq(tripsWithDeleted.id, world.trips.reef), eq(tripsWithDeleted.shopId, world.shopId)),
    );
  if (!trip) return "the departure is gone";
  const held = await db
    .select({ type: bookings.participantType })
    .from(bookings)
    .where(and(eq(bookings.tripId, world.trips.reef), eq(bookings.status, "booked")));
  const divers = held.filter((seat) => seat.type === "diver").length;
  if (held.length > trip.capacity) return `${held.length} seats on a departure of ${trip.capacity}`;
  if (trip.certificate !== null && trip.capacity > trip.certificate) {
    return `${trip.capacity} seats on a boat certified for ${trip.certificate}`;
  }
  if (
    trip.diverCapacity !== null &&
    trip.diverCapacity < trip.capacity &&
    divers > trip.diverCapacity
  ) {
    return `${divers} divers against a limit of ${trip.diverCapacity}`;
  }
  return null;
}

async function crewBroken(db: AppDb, world: World, course: boolean): Promise<string | null> {
  const rows = await db
    .select({ tripId: tripAssignments.tripId, personId: tripAssignments.personId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(eq(trips.shopId, world.shopId));
  const instructors = [world.crew.ines, world.crew.ivo];
  if (
    course &&
    !rows.some((row) => row.tripId === world.trips.reef && instructors.includes(row.personId))
  ) {
    return "a course session with no instructor";
  }
  return null;
}

const succeeded = (answer: unknown) =>
  answer === true ||
  answer === "restored" ||
  (typeof answer === "object" && answer !== null && "ok" in answer && answer.ok === true) ||
  (typeof answer === "object" && answer !== null && "trip" in answer && answer.trip !== null);

async function everyPair(doors: Record<string, Op>, shape: Shape, alone: readonly string[] = []) {
  const pg = await guardedDb();
  const broken: string[] = [];
  const landed = new Set<string>();
  let waited = 0;
  for (const [name, paused] of Object.entries(doors)) {
    for (const [other, meanwhile] of Object.entries(doors)) {
      const walk = await interruptAtEveryStatement(pg, {
        makeWorld: harbour(shape),
        paused,
        meanwhile: [meanwhile],
        check: async (db, world, answers) => {
          if (succeeded(answers.paused)) landed.add(name);
          return (
            (await departureBroken(db, world)) ??
            (await crewBroken(db, world, shape.course === true))
          );
        },
      });
      broken.push(...walk.broken.map((line) => `${name} / ${other}, ${line}`));
      waited += walk.waited;
    }
  }
  expect(broken).toEqual([]);
  expect(waited).toBeGreaterThan(0);
  expect([...landed].sort()).toEqual(
    Object.keys(doors)
      .filter((name) => !alone.includes(name))
      .sort(),
  );
}

describePostgres("crew, boat and limit writes beside seat sales, at every statement", () => {
  it.each([
    ["a full hull", { hull: 2, aboard: ["mate"], seats: { ana: { on: "reef" } } }],
    [
      "a full ratio",
      {
        course: true,
        capacity: 8,
        aboard: ["ines"],
        seats: {
          ana: { on: "reef" },
          ben: { on: "reef" },
          cleo: { on: "reef" },
          dev: { on: "reef" },
        },
      },
    ],
  ] satisfies [string, Shape][])("catches a seat granted past %s", async (_name, shape) => {
    const { db } = await guardedDb();
    const world = await harbour(shape)(db);
    await expect(
      insertBooking(db, {
        shopId: world.shopId,
        tripId: world.trips.reef,
        personId: world.people.eve,
      }),
    ).rejects.toThrow();
  });

  it("never sells a place a crew write has just taken", { timeout: 180_000 }, async () => {
    await everyPair(
      {
        "sell Cleo": sell("cleo"),
        "sell Dev a snorkel": sell("dev", "snorkeler"),
        "move Ben here": bringAcross("ben"),
        "undo Eve's removal": undo("eve"),
        "assign the captain": assign("cap"),
        "assign the instructor": assign("ines"),
        "save the crew": crewIs("mate", "cap"),
        "move crew here": crewAcross("ivo"),
      },
      {
        hull: 4,
        aboard: ["mate"],
        ashore: ["ivo"],
        seats: {
          ana: { on: "reef" },
          ben: { on: "wreck" },
          eve: { on: "reef", status: "cancelled" },
        },
      },
    );
  });

  it("never passes a seat or diver limit that is being lowered", { timeout: 180_000 }, async () => {
    await everyPair(
      {
        "sell Cleo": sell("cleo"),
        "Ana takes the plunge": takeThePlunge("ana"),
        "two seats": seatsSetTo(2),
        "one diver seat": diverSeats(1),
        "move Ben here": bringAcross("ben"),
      },
      {
        seats: { ana: { on: "reef", type: "snorkeler" }, ben: { on: "wreck" } },
      },
    );
  });

  it("never leaves more seats than the boat is certified for", { timeout: 180_000 }, async () => {
    await everyPair(
      {
        "swap to boat two": swapToBoatTwo,
        "certify boat two for two": certifyBoatTwo(2),
        "sell Cleo": sell("cleo"),
      },
      { capacity: 3, seats: { ana: { on: "reef" }, ben: { on: "reef" } } },
    );
  });

  it("never sells a student past the ratio, or unstaffs a session", {
    timeout: 180_000,
  }, async () => {
    await everyPair(
      {
        "sell Dev": sell("dev"),
        "sell Eve": sell("eve"),
        "take Ines off": unassign("ines"),
        "take Ivo off": unassign("ivo"),
        "move Ivo away": crewAway("ivo"),
        "save the crew": crewIs("ines"),
      },
      {
        course: true,
        capacity: 8,
        aboard: ["ines", "ivo"],
        seats: {
          ana: { on: "reef" },
          ben: { on: "reef" },
          cleo: { on: "reef" },
        },
      },
    );
  });
});
