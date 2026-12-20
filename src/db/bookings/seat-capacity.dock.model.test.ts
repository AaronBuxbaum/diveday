import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { boardingObservations, bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import {
  markBookingNoShow,
  settleDockObservations,
  undoBookingNoShow,
} from "@/features/boarding/no-show";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { cancelBooking, createBooking, restoreBooking } from "./bookings";

const ctx = fileScopedShopContext();
const MINUTE = 60_000;
const GUESTS = ["Dock Model One", "Dock Model Two", "Dock Model Three"] as const;

type Status = "held" | "cancelled" | "released" | "turnedAway";
type Sighting = "waiting" | "ashore" | "seatCancelled" | null;
type Seat = { status: Status; sighting: Sighting } | null;
type State = readonly Seat[];
type Step =
  | { kind: "book" | "cancel" | "restore" | "noShow" | "turnAway" | "theyreHere"; guest: number }
  | { kind: "tryAgain" };
type Doors = {
  release: "noShow" | "turnAway";
  tryAgain: boolean;
  capacity: number;
  guests: number;
};
type World = { shopId: string; tripId: string; staffId: string };
type BookingIds = readonly (string | null)[];

const seatsHeld = (state: State) => state.filter((seat) => seat?.status === "held").length;
const sightingsWaiting = (state: State) =>
  state.filter((seat) => seat?.status === "released" && seat.sighting === "waiting").length;
const placesTaken = (state: State) => seatsHeld(state) + sightingsWaiting(state);

function enabledSteps(state: State, doors: Doors): Step[] {
  const perGuest = state.flatMap((seat, guest): Step[] => {
    if (seat === null) return [{ kind: "book", guest }];
    if (seat.status === "cancelled") return [{ kind: "restore", guest }];
    if (seat.status === "held") {
      return [
        { kind: "cancel", guest },
        { kind: doors.release, guest },
      ];
    }
    return [
      { kind: "cancel", guest },
      ...(seat.sighting === null ? [{ kind: "theyreHere", guest } as const] : []),
    ];
  });
  const anySighting = state.some((seat) => seat?.sighting);
  return doors.tryAgain && anySighting ? [...perGuest, { kind: "tryAgain" }] : perGuest;
}

function settlePass(state: State, newest: number | null, capacity: number): State {
  const order = state
    .map((seat, guest) => ({ seat, guest }))
    .filter(({ seat, guest }) => seat?.sighting || guest === newest)
    .sort((left, right) => Number(left.guest === newest) - Number(right.guest === newest));
  let next = state;
  for (const { guest } of order) {
    const seat = next[guest];
    if (!seat) throw new Error(`guest ${guest} has a sighting and no seat`);
    const put = (changed: Seat) => {
      next = next.map((old, at) => (at === guest ? changed : old));
    };
    if (seat.status === "held") put({ status: "held", sighting: null });
    else if (seat.status === "cancelled") put({ status: "cancelled", sighting: "seatCancelled" });
    else if (seat.status === "turnedAway") put({ status: "turnedAway", sighting: "ashore" });
    else if (seatsHeld(next) < capacity) put({ status: "held", sighting: null });
    else put({ status: "released", sighting: "waiting" });
  }
  return next;
}

function modelStep(
  state: State,
  step: Step,
  capacity: number,
): { accepted: boolean; state: State } {
  if (step.kind === "tryAgain") return { accepted: true, state: settlePass(state, null, capacity) };
  const seat = state[step.guest] ?? null;
  const put = (next: Seat): State => state.map((old, guest) => (guest === step.guest ? next : old));
  if (step.kind === "book" || step.kind === "restore") {
    if (placesTaken(state) >= capacity) return { accepted: false, state };
    return { accepted: true, state: put({ status: "held", sighting: null }) };
  }
  if (seat === null) throw new Error(`${step.kind} is not enabled for a guest with no seat`);
  if (step.kind === "cancel")
    return { accepted: true, state: put({ ...seat, status: "cancelled" }) };
  if (step.kind === "noShow")
    return { accepted: true, state: put({ status: "released", sighting: null }) };
  if (step.kind === "turnAway") {
    return { accepted: true, state: put({ status: "turnedAway", sighting: null }) };
  }
  return { accepted: true, state: settlePass(state, step.guest, capacity) };
}

async function realStep(
  db: AppDb,
  world: World,
  ids: BookingIds,
  step: Step,
): Promise<{ accepted: boolean; ids: BookingIds }> {
  if (step.kind === "tryAgain") {
    await settleDockObservations(db, { shopId: world.shopId, tripId: world.tripId, by: "desk" });
    return { accepted: true, ids };
  }
  if (step.kind === "book") {
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.tripId,
      fullName: GUESTS[step.guest] ?? "Dock Model Diver",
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
  const staff = { shopId: world.shopId, bookingId, recordedByPersonId: world.staffId };
  if (step.kind === "cancel")
    return { accepted: (await cancelBooking(db, world.shopId, bookingId)).ok, ids };
  if (step.kind === "restore") {
    const outcome = await restoreBooking(db, world.shopId, bookingId);
    if (outcome !== "restored") expect(outcome).toBe("trip_full");
    return { accepted: outcome === "restored", ids };
  }
  if (step.kind === "noShow") return { accepted: (await markBookingNoShow(db, staff)).ok, ids };
  if (step.kind === "turnAway") {
    const outcome = await turnBookingAway(db, { ...staff, reason: "waiver" });
    expect(outcome).toMatchObject({ ok: true });
    return { accepted: outcome.ok, ids };
  }
  advanceClock(1);
  const undone = await undoBookingNoShow(db, staff);
  return { accepted: undone.ok, ids };
}

const SIGHTING_BY_CONFLICT: Record<string, Sighting> = {
  trip_full: "waiting",
  turned_away_departed: "ashore",
  seat_cancelled: "seatCancelled",
};

async function realState(db: AppDb, ids: BookingIds): Promise<State> {
  const known = ids.filter((id): id is string => id !== null);
  if (known.length === 0) return ids.map(() => null);
  const rows = await db
    .select({ id: bookings.id, status: bookings.status, turnedAwayAt: bookings.turnedAwayAt })
    .from(bookings)
    .where(inArray(bookings.id, known));
  const open = await db
    .select({
      bookingId: boardingObservations.bookingId,
      state: boardingObservations.state,
      conflictCode: boardingObservations.conflictCode,
    })
    .from(boardingObservations)
    .where(
      and(
        inArray(boardingObservations.bookingId, known),
        inArray(boardingObservations.state, ["pending", "conflict"]),
      ),
    );
  return ids.map((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return null;
    const sightings = open.filter((candidate) => candidate.bookingId === id);
    if (sightings.length > 1) throw new Error(`booking ${row.id} has two open sightings`);
    const [sighting] = sightings;
    if (sighting && sighting.state !== "conflict")
      throw new Error(`sighting left ${sighting.state}`);
    const code = sighting?.conflictCode ?? null;
    const mapped = code === null ? null : SIGHTING_BY_CONFLICT[code];
    if (mapped === undefined) throw new Error(`sighting on ${row.id} stands as ${code}`);
    if (row.status === "booked") return { status: "held", sighting: mapped };
    if (row.status === "cancelled") return { status: "cancelled", sighting: mapped };
    if (row.status !== "no_show")
      throw new Error(`booking ${row.id} left the model as ${row.status}`);
    return { status: row.turnedAwayAt ? "turnedAway" : "released", sighting: mapped };
  });
}

async function walkTheDock(doors: Doors) {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Dock model departure",
    startsAt: new Date(nowMs() + 48 * 60 * MINUTE),
    endsAt: new Date(nowMs() + 52 * 60 * MINUTE),
    capacity: doors.capacity,
  });
  if (!trip) throw new Error("dock model departure not created");
  const startsAt = new Date(nowMs() - 10 * MINUTE);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt, endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE) })
    .where(eq(tripsWithDeleted.id, trip.id));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("the seeded shop has no staff");
  const world: World = { shopId: shop.id, tripId: trip.id, staffId: staff.person.id };
  const empty: State = GUESTS.slice(0, doors.guests).map(() => null);
  return walkEveryState<State, Step, BookingIds>({
    db,
    start: empty,
    startReal: empty.map(() => null),
    steps: (state) => enabledSteps(state, doors),
    check: (state) => {
      expect(seatsHeld(state), JSON.stringify(state)).toBeLessThanOrEqual(doors.capacity);
      expect(sightingsWaiting(state), JSON.stringify(state)).toBeLessThanOrEqual(1);
      expect(
        state.filter((seat) => seat?.status === "held" && seat.sighting !== null),
        JSON.stringify(state),
      ).toEqual([]);
    },
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step, doors.capacity);
      const real = await realStep(inside, world, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, real.ids), trail).toEqual(expected.state);
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  });
}

describe("the dock's seat doors, checked against a model in every reachable state", () => {
  it("a no-show frees the seat for a walk-up, and They're here takes the next seat without passing the boat", async () => {
    const walked = await walkTheDock({ release: "noShow", tryAgain: true, capacity: 2, guests: 3 });

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 18,
        "states": 144,
        "steps": 714,
      }
    `);
  }, 120_000);

  it("a turn-away frees the seat and keeps the diver ashore once the boat was due out, whatever the desk taps next", async () => {
    const walked = await walkTheDock({
      release: "turnAway",
      tryAgain: true,
      capacity: 1,
      guests: 2,
    });

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 8,
        "states": 48,
        "steps": 155,
      }
    `);
  }, 120_000);
});
