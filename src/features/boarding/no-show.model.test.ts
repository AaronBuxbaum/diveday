import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { markBookingNoShow, undoBookingNoShow } from "./no-show";

const ctx = fileScopedShopContext();
const MINUTE = 60_000;
const CAPACITY = 2;
const GUESTS = ["Model Early Diver", "Model Second Diver", "Model Walk-up"] as const;

type Seat = "held" | "released" | null;
type State = readonly Seat[];
type Step = { kind: "book" | "no-show" | "undo"; guest: number };
type World = { shopId: string; tripId: string; staffId: string };

const heldSeats = (state: State) => state.filter((seat) => seat === "held").length;

function enabledSteps(state: State): Step[] {
  return state.flatMap((seat, guest): Step[] => {
    if (seat === null) return [{ kind: "book", guest }];
    return [{ kind: seat === "held" ? "no-show" : "undo", guest }];
  });
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  const put = (seat: Seat) => state.map((old, guest) => (guest === step.guest ? seat : old));
  if (step.kind === "no-show") return { accepted: true, state: put("released") };
  const room = heldSeats(state) < CAPACITY;
  if (!room) return { accepted: false, state };
  return { accepted: true, state: put("held") };
}

async function realStep(
  db: AppDb,
  world: World,
  ids: readonly (string | null)[],
  step: Step,
): Promise<{ accepted: boolean; ids: readonly (string | null)[] }> {
  if (step.kind === "book") {
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.tripId,
      fullName: GUESTS[step.guest] ?? "Model Diver",
    });
    if (!outcome.ok) return { accepted: false, ids };
    return {
      accepted: true,
      ids: ids.map((id, at) => (at === step.guest ? outcome.bookingId : id)),
    };
  }
  const bookingId = ids[step.guest];
  if (!bookingId) throw new Error(`${step.kind} needs a seat the guest already has`);
  const input = { shopId: world.shopId, bookingId, recordedByPersonId: world.staffId };
  if (step.kind === "no-show") return { accepted: (await markBookingNoShow(db, input)).ok, ids };
  const undone = await undoBookingNoShow(db, input);
  return { accepted: undone.ok && "state" in undone && undone.state === "applied", ids };
}

async function realState(db: AppDb, ids: readonly (string | null)[]): Promise<State> {
  const known = ids.filter((id): id is string => id !== null);
  const rows =
    known.length === 0
      ? []
      : await db
          .select({ id: bookings.id, status: bookings.status })
          .from(bookings)
          .where(inArray(bookings.id, known));
  return ids.map((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return null;
    if (row.status === "booked") return "held";
    if (row.status === "no_show") return "released";
    throw new Error(`booking ${row.id} left the model as ${row.status}`);
  });
}

async function walkTheDock() {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() - 10 * MINUTE);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Model dock departure",
    startsAt: new Date(nowMs() + 48 * 60 * MINUTE),
    endsAt: new Date(nowMs() + 52 * 60 * MINUTE),
    capacity: CAPACITY,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ startsAt, endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE) })
    .where(eq(tripsWithDeleted.id, trip.id));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("the seeded shop has no staff");
  const world: World = { shopId: shop.id, tripId: trip.id, staffId: staff.person.id };
  const empty: State = GUESTS.map(() => null);
  return walkEveryState<State, Step, readonly (string | null)[]>({
    db,
    start: empty,
    startReal: empty.map(() => null),
    steps: enabledSteps,
    check: (state) => expect(heldSeats(state), JSON.stringify(state)).toBeLessThanOrEqual(CAPACITY),
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step);
      const real = await realStep(inside, world, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, real.ids), trail).toEqual(expected.state);
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  });
}

describe("a no-show releases a seat and its undo takes one back, in every reachable state", () => {
  it("never seats past the boat when a walk-up takes a released seat and the no-show is undone", async () => {
    const walked = await walkTheDock();

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 6,
        "states": 26,
        "steps": 78,
      }
    `);
  }, 60_000);
});
