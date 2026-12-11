import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { seatHeld } from "@/db/trips/trips-queries";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { cancelBooking } from "./cancel";
import { createBooking, createBookingParty } from "./create";

const ctx = fileScopedShopContext();

const BOAT_PLACES = 3;
const DIVER_PLACES = 2;

const UNITS: readonly { name: string; seats: readonly ParticipantType[] }[] = [
  { name: "two divers", seats: ["diver", "diver"] },
  { name: "a diver and a snorkeler", seats: ["diver", "snorkeler"] },
  { name: "a lone diver", seats: ["diver"] },
  { name: "a lone snorkeler", seats: ["snorkeler"] },
];

type State = readonly boolean[];
type Step = { kind: "book" | "cancel"; unit: number };
type Real = readonly (readonly string[])[];
type World = { shopId: string; tripId: string };

const seatsOf = (unit: number) => UNITS[unit]?.seats ?? [];

function aboard(state: State) {
  const seats = state.flatMap((held, unit) => (held ? seatsOf(unit) : []));
  return { all: seats.length, divers: seats.filter((type) => type === "diver").length };
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  const put = (held: boolean) => state.map((old, unit) => (unit === step.unit ? held : old));
  if (step.kind === "cancel") return { accepted: true, state: put(false) };
  const after = aboard(put(true));
  return after.all <= BOAT_PLACES && after.divers <= DIVER_PLACES
    ? { accepted: true, state: put(true) }
    : { accepted: false, state };
}

async function realStep(
  db: AppDb,
  world: World,
  ids: Real,
  step: Step,
): Promise<{ accepted: boolean; ids: Real }> {
  const seats = seatsOf(step.unit);
  if (step.kind === "cancel") {
    for (const bookingId of [...(ids[step.unit] ?? [])].reverse()) {
      const outcome = await cancelBooking(db, world.shopId, bookingId);
      if (!outcome.ok) return { accepted: false, ids };
    }
    return { accepted: true, ids: ids.map((held, unit) => (unit === step.unit ? [] : held)) };
  }
  const request = (participantType: ParticipantType, seat: number) => ({
    actor: "staff" as const,
    shopId: world.shopId,
    tripId: world.tripId,
    fullName: `Model ${UNITS[step.unit]?.name} ${seat + 1}`,
    participantType,
  });
  const written =
    seats.length === 1
      ? await createBooking(db, request(seats[0] ?? "diver", 0)).then((outcome) =>
          outcome.ok ? [outcome.bookingId] : null,
        )
      : await createBookingParty(db, seats.map(request)).then((outcome) =>
          outcome.ok ? outcome.bookings.map((seat) => seat.bookingId) : null,
        );
  if (!written) return { accepted: false, ids };
  return { accepted: true, ids: ids.map((held, unit) => (unit === step.unit ? written : held)) };
}

async function realState(db: AppDb, world: World): Promise<{ all: number; divers: number }> {
  const held = await db
    .select({ type: bookings.participantType })
    .from(bookings)
    .where(and(eq(bookings.tripId, world.tripId), seatHeld));
  return { all: held.length, divers: held.filter((row) => row.type === "diver").length };
}

async function walkTheParties() {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Model party departure",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: BOAT_PLACES,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ diverCapacity: DIVER_PLACES, snorkelerPriceCents: 0 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const world: World = { shopId: shop.id, tripId: trip.id };
  const nobody: State = UNITS.map(() => false);
  return walkEveryState<State, Step, Real>({
    db,
    start: nobody,
    startReal: UNITS.map(() => []),
    steps: (state) => state.map((held, unit): Step => ({ kind: held ? "cancel" : "book", unit })),
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step);
      const real = await realStep(inside, world, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, world), trail).toEqual(aboard(expected.state));
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  });
}

describe("a party takes every seat it asks for or none, in every reachable state", () => {
  it("never seats part of a party and never passes the boat or the divers' places", async () => {
    const walked = await walkTheParties();

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 12,
        "states": 9,
        "steps": 36,
      }
    `);
  }, 60_000);
});
