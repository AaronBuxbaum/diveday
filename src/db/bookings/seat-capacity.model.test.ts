import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, trips } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking, createBooking, moveBooking, restoreBooking } from "./bookings";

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

type Seat = { trip: TripKey; held: boolean } | null;
type State = readonly Seat[];

type Step =
  | { kind: "book"; guest: number; trip: TripKey }
  | { kind: "cancel"; guest: number }
  | { kind: "restore"; guest: number }
  | { kind: "move"; guest: number };

const otherTrip = (trip: TripKey): TripKey => (trip === "a" ? "b" : "a");

function heldOn(state: State, trip: TripKey) {
  const seats = state.flatMap((seat, guest) => (seat?.held && seat.trip === trip ? [guest] : []));
  return {
    aboard: seats.length,
    divers: seats.filter((guest) => GUESTS[guest]?.participantType === "diver").length,
  };
}

function hasRoom(state: State, trip: TripKey, guest: number): boolean {
  const held = heldOn(state, trip);
  const limit = LIMITS[trip];
  if (held.aboard >= limit.capacity) return false;
  const isDiver = GUESTS[guest]?.participantType === "diver";
  return !(isDiver && limit.diverCapacity !== null && held.divers >= limit.diverCapacity);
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

function enabledSteps(state: State): Step[] {
  return state.flatMap((seat, guest): Step[] => {
    if (seat === null) return TRIP_KEYS.map((trip) => ({ kind: "book", guest, trip }));
    if (seat.held)
      return [
        { kind: "cancel", guest },
        { kind: "move", guest },
      ];
    return [{ kind: "restore", guest }];
  });
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  const seat = state[step.guest] ?? null;
  const put = (next: Seat): State => state.map((old, guest) => (guest === step.guest ? next : old));
  if (step.kind === "book") {
    return hasRoom(state, step.trip, step.guest)
      ? { accepted: true, state: put({ trip: step.trip, held: true }) }
      : { accepted: false, state };
  }
  if (seat === null) throw new Error(`${step.kind} is not enabled for a guest with no seat`);
  if (step.kind === "cancel")
    return { accepted: true, state: put({ trip: seat.trip, held: false }) };
  const target = step.kind === "move" ? otherTrip(seat.trip) : seat.trip;
  return hasRoom(state, target, step.guest)
    ? { accepted: true, state: put({ trip: target, held: true }) }
    : { accepted: false, state };
}

type World = {
  shopId: string;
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
          .select({ id: bookings.id, tripId: bookings.tripId, status: bookings.status })
          .from(bookings)
          .where(inArray(bookings.id, known));
  return ids.map((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return null;
    const trip = TRIP_KEYS.find((key) => world.tripIds[key] === row.tripId);
    if (!trip) throw new Error(`booking ${row.id} sits on a departure outside the model`);
    return { trip, held: row.status === "booked" };
  });
}

class Unwind extends Error {}

describe("seat capacity, checked against a model in every reachable state", () => {
  it("never seats past either limit, and agrees with the model on every step", async () => {
    const { db, shop } = ctx;
    const tripIds = {} as Record<TripKey, string>;
    for (const key of TRIP_KEYS) {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title: `Model departure ${key}`,
        startsAt: new Date("2031-08-02T12:00:00Z"),
        endsAt: new Date("2031-08-02T16:00:00Z"),
        capacity: LIMITS[key].capacity,
      });
      if (!trip) throw new Error(`model departure ${key} not created`);
      await db
        .update(trips)
        .set({ diverCapacity: LIMITS[key].diverCapacity })
        .where(eq(trips.id, trip.id));
      tripIds[key] = trip.id;
    }
    const world: World = { shopId: shop.id, tripIds };
    const seen = new Set<string>();
    const tally = { steps: 0, refused: 0 };

    async function explore(at: AppDb, state: State, ids: BookingIds): Promise<void> {
      expect(withinLimits(state), JSON.stringify(state)).toBe(true);
      for (const step of enabledSteps(state)) {
        const expected = modelStep(state, step);
        await at
          .transaction(async (tx) => {
            const inside = tx as unknown as AppDb;
            const real = await realStep(inside, world, state, ids, step);
            const trail = JSON.stringify({ state, step });
            expect(real.accepted, trail).toBe(expected.accepted);
            expect(await realState(inside, world, real.ids), trail).toEqual(expected.state);
            tally.steps += 1;
            if (!expected.accepted) tally.refused += 1;
            const key = JSON.stringify(expected.state);
            if (expected.accepted && !seen.has(key)) {
              seen.add(key);
              await explore(inside, expected.state, real.ids);
            }
            throw new Unwind();
          })
          .catch((error: unknown) => {
            if (!(error instanceof Unwind)) throw error;
          });
      }
    }

    const empty: State = GUESTS.map(() => null);
    seen.add(JSON.stringify(empty));
    await explore(
      db,
      empty,
      empty.map(() => null),
    );

    expect(tally.refused).toBeGreaterThan(0);
    expect({ states: seen.size, steps: tally.steps }).toMatchInlineSnapshot(`
      {
        "states": 107,
        "steps": 500,
      }
    `);
  }, 120_000);
});
