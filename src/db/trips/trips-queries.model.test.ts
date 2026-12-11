import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getTripManifests } from "@/db/boarding/manifests";
import { cancelBooking, createBooking, restoreBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { boats, bookings, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { createTrip, setTripCrew } from "@/db/trips/trips";
import { departureBoatSafetyOfManifest } from "@/features/boarding/manifest-boat-safety";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

const DEPARTURE_PLACES = 3;
const HULL_TOTAL_PEOPLE = 3;
const PASSENGER_CERTIFICATE = 2;
const GUESTS = ["Model Hull Diver One", "Model Hull Diver Two", "Model Hull Diver Three"] as const;
const CREW = [SEEDED_OWNER_EMAIL, SEEDED_CAPTAIN_EMAIL] as const;

type Seat = "held" | "released" | null;
type State = { seats: readonly Seat[]; crew: readonly boolean[] };
type Step =
  | { kind: "book" | "cancel" | "restore"; guest: number }
  | { kind: "crew"; member: number };
type Real = readonly (string | null)[];
type World = { shopId: string; tripId: string; timeZone: string; crewIds: readonly string[] };

const passengers = (state: State) => state.seats.filter((seat) => seat === "held").length;
const crewAboard = (state: State) => state.crew.filter(Boolean).length;

function oneMoreFits(state: State): boolean {
  const aboard = passengers(state) + 1;
  return (
    aboard <= DEPARTURE_PLACES &&
    aboard <= PASSENGER_CERTIFICATE &&
    aboard + crewAboard(state) <= HULL_TOTAL_PEOPLE
  );
}

function enabledSteps(state: State): Step[] {
  const seatSteps = state.seats.map(
    (seat, guest): Step => ({
      kind: seat === null ? "book" : seat === "held" ? "cancel" : "restore",
      guest,
    }),
  );
  return [...seatSteps, ...state.crew.map((_, member): Step => ({ kind: "crew", member }))];
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  if (step.kind === "crew") {
    const crew = state.crew.map((on, member) => (member === step.member ? !on : on));
    return { accepted: true, state: { ...state, crew } };
  }
  const put = (seat: Seat): State => ({
    ...state,
    seats: state.seats.map((old, guest) => (guest === step.guest ? seat : old)),
  });
  if (step.kind === "cancel") return { accepted: true, state: put("released") };
  return oneMoreFits(state) ? { accepted: true, state: put("held") } : { accepted: false, state };
}

async function realStep(
  db: AppDb,
  world: World,
  state: State,
  ids: Real,
  step: Step,
): Promise<{ accepted: boolean; ids: Real }> {
  if (step.kind === "crew") {
    const crew = world.crewIds.filter((_, member) =>
      member === step.member ? !state.crew[member] : state.crew[member],
    );
    return { accepted: await setTripCrew(db, world.shopId, world.tripId, crew), ids };
  }
  if (step.kind === "book") {
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.tripId,
      fullName: GUESTS[step.guest] ?? "Model Hull Diver",
    });
    if (!outcome.ok) {
      expect(outcome.reason).toBe("trip_full");
      return { accepted: false, ids };
    }
    return {
      accepted: true,
      ids: ids.map((id, at) => (at === step.guest ? outcome.bookingId : id)),
    };
  }
  const bookingId = ids[step.guest];
  if (!bookingId) throw new Error(`${step.kind} needs a seat the guest already has`);
  if (step.kind === "cancel") {
    return { accepted: (await cancelBooking(db, world.shopId, bookingId)).ok, ids };
  }
  return { accepted: (await restoreBooking(db, world.shopId, bookingId)) === "restored", ids };
}

async function realState(db: AppDb, world: World, ids: Real): Promise<State> {
  const known = ids.filter((id): id is string => id !== null);
  const rows =
    known.length === 0
      ? []
      : await db
          .select({ id: bookings.id, status: bookings.status })
          .from(bookings)
          .where(inArray(bookings.id, known));
  const assigned = await db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, world.tripId));
  return {
    seats: ids.map((id) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      return row.status === "booked" ? "held" : "released";
    }),
    crew: world.crewIds.map((id) => assigned.some((row) => row.personId === id)),
  };
}

async function departureSaysOverTotalPersons(db: AppDb, world: World): Promise<number | null> {
  const departure = (await getTripManifests(db, world.shopId, world.tripId))?.find(
    (manifest) => manifest.checkpoint === "departure",
  );
  if (!departure) throw new Error("model departure has no manifest");
  const safety = await departureBoatSafetyOfManifest(db, world.shopId, departure, {
    timeZone: world.timeZone,
    now: nowDate(),
  });
  const notice = safety?.notices.find((entry) => entry.code === "over_total_persons");
  return notice?.code === "over_total_persons" ? notice.persons : null;
}

async function walkTheHull() {
  const { db, shop } = ctx;
  const [boat] = await db
    .insert(boats)
    .values({
      shopId: shop.id,
      name: "Model hull",
      capacity: HULL_TOTAL_PEOPLE,
      certifiedPassengers: PASSENGER_CERTIFICATE,
      certifiedTotalPersons: HULL_TOTAL_PEOPLE,
    })
    .returning({ id: boats.id });
  if (!boat) throw new Error("model hull not created");
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Model hull departure",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: DEPARTURE_PLACES,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ boatId: boat.id, capacity: DEPARTURE_PLACES })
    .where(eq(tripsWithDeleted.id, trip.id));
  const crewIds = await Promise.all(CREW.map((email) => seededStaffPersonId(db, shop.id, email)));
  const world: World = { shopId: shop.id, tripId: trip.id, timeZone: shop.timezone, crewIds };
  let overTheHullSaid = 0;
  const hullRead = new Set<string>();
  const start: State = { seats: GUESTS.map(() => null), crew: CREW.map(() => false) };
  const walked = await walkEveryState<State, Step, Real>({
    db,
    start,
    startReal: GUESTS.map(() => null),
    steps: enabledSteps,
    check: (state) =>
      expect(passengers(state), JSON.stringify(state)).toBeLessThanOrEqual(PASSENGER_CERTIFICATE),
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step);
      const real = await realStep(inside, world, state, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, world, real.ids), trail).toEqual(expected.state);
      const people = passengers(expected.state) + crewAboard(expected.state);
      const key = JSON.stringify(expected.state);
      if (!hullRead.has(key)) {
        hullRead.add(key);
        const said = await departureSaysOverTotalPersons(inside, world);
        expect(said, trail).toBe(people > HULL_TOTAL_PEOPLE ? people : null);
        if (said !== null) overTheHullSaid += 1;
      }
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  });
  return { ...walked, overTheHullSaid };
}

describe("a boat's certificate and hull, counting crew, in every reachable state", () => {
  it("never grants a seat past the certificate or past the hull with its crew aboard, and says so when crew overfill it", async () => {
    const walked = await walkTheHull();

    expect(walked.overTheHullSaid).toBeGreaterThan(0);
    expect(walked).toMatchInlineSnapshot(`
      {
        "overTheHullSaid": 6,
        "refused": 48,
        "states": 104,
        "steps": 520,
      }
    `);
  }, 60_000);
});
