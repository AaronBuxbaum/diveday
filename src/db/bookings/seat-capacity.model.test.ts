import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { type ModelWorld, walkAndChart, walkEveryState } from "@/test/model-walk";
import {
  cancelBooking,
  createBooking,
  moveBooking,
  restoreBooking,
  setBookingParticipantType,
} from "./bookings";

const ctx = fileScopedShopContext();

const TRIP_KEYS = ["a", "b"] as const;
type TripKey = (typeof TRIP_KEYS)[number];

const LIMITS: Record<TripKey, { capacity: number; diverCapacity: number | null }> = {
  a: { capacity: 2, diverCapacity: 1 },
  b: { capacity: 1, diverCapacity: null },
};

const GUESTS = [
  { fullName: "Model Diver One", participantType: "diver" },
  { fullName: "Model Diver Two", participantType: "diver" },
  { fullName: "Model Snorkeler", participantType: "snorkeler" },
] as const;

type SeatType = (typeof GUESTS)[number]["participantType"];
type Seat = { trip: TripKey; held: boolean; type: SeatType } | null;
type State = readonly Seat[];

type Step =
  | { kind: "book"; guest: number; trip: TripKey }
  | { kind: "cancel"; guest: number }
  | { kind: "restore"; guest: number }
  | { kind: "move"; guest: number }
  | { kind: "retype"; guest: number };

const otherTrip = (trip: TripKey): TripKey => (trip === "a" ? "b" : "a");
const otherType = (type: SeatType): SeatType => (type === "diver" ? "snorkeler" : "diver");
const bookedAs = (guest: number): SeatType => GUESTS[guest]?.participantType ?? "diver";

function heldOn(state: State, trip: TripKey) {
  const seats = state.flatMap((seat) => (seat?.held && seat.trip === trip ? [seat] : []));
  return {
    aboard: seats.length,
    divers: seats.filter((seat) => seat.type === "diver").length,
  };
}

function hasDiverRoom(state: State, trip: TripKey): boolean {
  const limit = LIMITS[trip];
  return (
    limit.diverCapacity === null ||
    limit.diverCapacity >= limit.capacity ||
    heldOn(state, trip).divers < limit.diverCapacity
  );
}

function hasRoom(state: State, trip: TripKey, type: SeatType): boolean {
  if (heldOn(state, trip).aboard >= LIMITS[trip].capacity) return false;
  return type !== "diver" || hasDiverRoom(state, trip);
}

function withinLimits(state: State): boolean {
  return TRIP_KEYS.every((trip) => {
    const held = heldOn(state, trip);
    const limit = LIMITS[trip];
    return (
      held.aboard <= limit.capacity &&
      (limit.diverCapacity === null || held.divers <= limit.diverCapacity)
    );
  });
}

type Doors = { trips: readonly TripKey[]; move: boolean; retype: boolean };

function enabledSteps(state: State, doors: Doors): Step[] {
  return state.flatMap((seat, guest): Step[] => {
    if (seat === null) return doors.trips.map((trip) => ({ kind: "book", guest, trip }));
    if (!seat.held) return [{ kind: "restore", guest }];
    return [
      { kind: "cancel", guest },
      ...(doors.move ? [{ kind: "move", guest } as const] : []),
      ...(doors.retype ? [{ kind: "retype", guest } as const] : []),
    ];
  });
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  const seat = state[step.guest] ?? null;
  const put = (next: Seat): State => state.map((old, guest) => (guest === step.guest ? next : old));
  if (step.kind === "book") {
    const type = bookedAs(step.guest);
    return hasRoom(state, step.trip, type)
      ? { accepted: true, state: put({ trip: step.trip, held: true, type }) }
      : { accepted: false, state };
  }
  if (seat === null) throw new Error(`${step.kind} is not enabled for a guest with no seat`);
  if (step.kind === "cancel") return { accepted: true, state: put({ ...seat, held: false }) };
  if (step.kind === "retype") {
    const to = otherType(seat.type);
    return to !== "diver" || hasDiverRoom(state, seat.trip)
      ? { accepted: true, state: put({ ...seat, type: to }) }
      : { accepted: false, state };
  }
  const target = step.kind === "move" ? otherTrip(seat.trip) : seat.trip;
  return hasRoom(state, target, seat.type)
    ? { accepted: true, state: put({ ...seat, trip: target, held: true }) }
    : { accepted: false, state };
}

type World = {
  shopId: string;
  staffPersonId: string;
  tripIds: Record<TripKey, string>;
};
type BookingIds = readonly (string | null)[];

async function realStep(
  db: AppDb,
  world: World,
  state: State,
  ids: BookingIds,
  step: Step,
): Promise<{ accepted: boolean; ids: BookingIds }> {
  const guest = GUESTS[step.guest];
  if (!guest) throw new Error(`no guest ${step.guest}`);
  if (step.kind === "book") {
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.tripIds[step.trip],
      fullName: guest.fullName,
      participantType: guest.participantType,
    });
    if (!outcome.ok) {
      expect(["trip_full", "divers_full"]).toContain(outcome.reason);
      return { accepted: false, ids };
    }
    return {
      accepted: true,
      ids: ids.map((id, index) => (index === step.guest ? outcome.bookingId : id)),
    };
  }
  const bookingId = ids[step.guest];
  const seat = state[step.guest];
  if (!bookingId || !seat) throw new Error(`${step.kind} needs a seat the guest already has`);
  if (step.kind === "cancel") {
    const outcome = await cancelBooking(db, world.shopId, bookingId);
    return { accepted: outcome.ok, ids };
  }
  if (step.kind === "restore") {
    const outcome = await restoreBooking(db, world.shopId, bookingId);
    if (outcome !== "restored") expect(["trip_full", "divers_full"]).toContain(outcome);
    return { accepted: outcome === "restored", ids };
  }
  if (step.kind === "retype") {
    const outcome = await setBookingParticipantType(db, {
      shopId: world.shopId,
      tripId: world.tripIds[seat.trip],
      bookingId,
      to: otherType(seat.type),
      actorPersonId: world.staffPersonId,
    });
    if (!outcome.ok) expect(outcome.reason).toBe("divers_full");
    return { accepted: outcome.ok, ids };
  }
  const outcome = await moveBooking(db, {
    shopId: world.shopId,
    fromTripId: world.tripIds[seat.trip],
    toTripId: world.tripIds[otherTrip(seat.trip)],
    bookingId,
  });
  if (!outcome.ok) expect(["trip_full", "divers_full"]).toContain(outcome.reason);
  return { accepted: outcome.ok, ids };
}

async function realState(db: AppDb, world: World, ids: BookingIds): Promise<State> {
  const known = ids.filter((id): id is string => id !== null);
  const rows =
    known.length === 0
      ? []
      : await db
          .select({
            id: bookings.id,
            tripId: bookings.tripId,
            status: bookings.status,
            type: bookings.participantType,
          })
          .from(bookings)
          .where(inArray(bookings.id, known));
  return ids.map((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return null;
    const trip = TRIP_KEYS.find((key) => world.tripIds[key] === row.tripId);
    if (!trip) throw new Error(`booking ${row.id} sits on a departure outside the model`);
    if (row.type === "rider") throw new Error(`booking ${row.id} became a rider`);
    return { trip, held: row.status === "booked", type: row.type };
  });
}

async function walkSeats(doors: Doors, chart?: string) {
  const { db, shop } = ctx;
  const departure = async (key: TripKey) => {
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: `Model departure ${key}`,
      startsAt: new Date("2031-08-02T12:00:00Z"),
      endsAt: new Date("2031-08-02T16:00:00Z"),
      capacity: LIMITS[key].capacity,
    });
    if (!trip) throw new Error(`model departure ${key} not created`);
    await db
      .update(tripsWithDeleted)
      .set({ diverCapacity: LIMITS[key].diverCapacity })
      .where(eq(tripsWithDeleted.id, trip.id));
    return trip.id;
  };
  const tripIds: Record<TripKey, string> = { a: await departure("a"), b: await departure("b") };
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("the seeded shop has no staff");
  const world: World = { shopId: shop.id, staffPersonId: staff.person.id, tripIds };
  const empty: State = GUESTS.map(() => null);
  const seats: ModelWorld<State, Step, BookingIds> = {
    db,
    start: empty,
    startReal: empty.map(() => null),
    steps: (state) => enabledSteps(state, doors),
    check: (state) => expect(withinLimits(state), JSON.stringify(state)).toBe(true),
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step);
      const real = await realStep(inside, world, state, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, world, real.ids), trail).toEqual(expected.state);
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  };
  if (!chart) return walkEveryState(seats);
  const { chart: _drawn, ...walk } = await walkAndChart(seats, {
    name: chart,
    state: seatsByTrip,
    step: (step) => (step.kind === "book" ? `book on ${step.trip}` : step.kind),
  });
  return walk;
}

function seatsByTrip(state: State): string {
  const onTrip = TRIP_KEYS.map(
    (trip) => `${trip} ${heldOn(state, trip).aboard}/${LIMITS[trip].capacity}`,
  );
  const released = state.some((seat) => seat && !seat.held);
  return `${onTrip.join(", ")}${released ? ", a seat cancelled" : ""}`;
}

describe("seat capacity, checked against a model in every reachable state", () => {
  it("never seats past either limit across two departures, and agrees with the model on every step", async () => {
    const walked = await walkSeats(
      { trips: TRIP_KEYS, move: true, retype: false },
      "seat-capacity",
    );

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 98,
        "states": 107,
        "steps": 500,
      }
    `);
  }, 120_000);

  it("never lets a snorkeler become a diver past the divers-only limit", async () => {
    const walked = await walkSeats({ trips: ["a"], move: false, retype: true });

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 75,
        "states": 108,
        "steps": 432,
      }
    `);
  }, 120_000);
});
