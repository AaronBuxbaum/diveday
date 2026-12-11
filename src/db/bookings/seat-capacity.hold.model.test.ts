import { and, inArray, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { setBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { createTrip, heldSeatCounts } from "@/db/trips/trips";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { cancelBooking, createBooking, createBookingParty, expireGroupHolds } from "./bookings";

const ctx = fileScopedShopContext();

const BOAT_PLACES = 3;
const PARTY = ["Hold Organizer", "Hold Friend"] as const;
const LONE = ["Hold Walk-in One", "Hold Walk-in Two"] as const;

type PartySeat = "holding" | "due" | "paid" | "expired";
type State = { party: readonly PartySeat[] | null; lone: readonly boolean[] };
type Step =
  | { kind: "bookParty" }
  | { kind: "holdRunsOut" }
  | { kind: "hourlySweep" }
  | { kind: "pay"; seat: number }
  | { kind: "book"; guest: number }
  | { kind: "cancel"; guest: number };
type Real = { party: readonly string[]; lone: readonly (string | null)[] };
type World = { shopId: string; tripId: string };

const stillSeated = (seat: PartySeat) => seat !== "expired";
const seatsHeld = (state: State) =>
  (state.party ?? []).filter(stillSeated).length + state.lone.filter(Boolean).length;
const expireDue = (party: State["party"]) =>
  party?.map((seat) => (seat === "due" ? "expired" : seat)) ?? null;

function enabledSteps(state: State): Step[] {
  const party = state.party;
  const partySteps: Step[] =
    party === null
      ? [{ kind: "bookParty" }]
      : [
          ...party.flatMap((seat, at): Step[] =>
            seat === "holding" || seat === "due" ? [{ kind: "pay", seat: at }] : [],
          ),
          ...(party.includes("holding") ? [{ kind: "holdRunsOut" } as const] : []),
          ...(party.includes("due") ? [{ kind: "hourlySweep" } as const] : []),
        ];
  const loneSteps = state.lone.map(
    (held, guest): Step => ({ kind: held ? "cancel" : "book", guest }),
  );
  return [...partySteps, ...loneSteps];
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  if (step.kind === "holdRunsOut") {
    const party = state.party?.map((seat) => (seat === "holding" ? "due" : seat)) ?? null;
    return { accepted: true, state: { ...state, party } };
  }
  if (step.kind === "hourlySweep") {
    return { accepted: true, state: { ...state, party: expireDue(state.party) } };
  }
  if (step.kind === "pay") {
    const party = state.party?.map((seat, at) => (at === step.seat ? "paid" : seat)) ?? null;
    return { accepted: true, state: { ...state, party } };
  }
  if (step.kind === "cancel") {
    const lone = state.lone.map((held, at) => (at === step.guest ? false : held));
    return { accepted: true, state: { ...state, lone } };
  }
  const swept: State = { ...state, party: expireDue(state.party) };
  if (step.kind === "bookParty") {
    return seatsHeld(swept) + PARTY.length <= BOAT_PLACES
      ? { accepted: true, state: { ...swept, party: PARTY.map(() => "holding") } }
      : { accepted: false, state };
  }
  if (seatsHeld(swept) >= BOAT_PLACES) return { accepted: false, state };
  const lone = swept.lone.map((held, at) => (at === step.guest ? true : held));
  return { accepted: true, state: { ...swept, lone } };
}

async function realStep(
  db: AppDb,
  world: World,
  real: Real,
  step: Step,
): Promise<{ accepted: boolean; real: Real }> {
  const { shopId, tripId } = world;
  if (step.kind === "bookParty") {
    const outcome = await createBookingParty(
      db,
      PARTY.map((fullName, seat) => ({
        actor: "public" as const,
        shopId,
        tripId,
        fullName,
        ...(seat === 0 ? { email: "hold-organizer@example.com" } : {}),
      })),
      { holdUntil: new Date(nowMs() + 12 * HOUR_MS) },
    );
    if (!outcome.ok) {
      expect(outcome.reason).toBe("trip_full");
      return { accepted: false, real };
    }
    return { accepted: true, real: { ...real, party: outcome.bookings.map((s) => s.bookingId) } };
  }
  if (step.kind === "holdRunsOut") {
    await db
      .update(bookings)
      .set({ groupHoldUntil: nowDate() })
      .where(and(inArray(bookings.id, [...real.party]), isNotNull(bookings.groupHoldUntil)));
    return { accepted: true, real };
  }
  if (step.kind === "hourlySweep") {
    await expireGroupHolds(db, nowDate());
    return { accepted: true, real };
  }
  if (step.kind === "pay") {
    const bookingId = real.party[step.seat];
    if (!bookingId) throw new Error(`party seat ${step.seat} was never written`);
    const paid = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 10_000,
    });
    return { accepted: paid !== null, real };
  }
  if (step.kind === "cancel") {
    const bookingId = real.lone[step.guest];
    if (!bookingId) throw new Error("cancel needs a seat the guest already has");
    return { accepted: (await cancelBooking(db, shopId, bookingId)).ok, real };
  }
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName: LONE[step.guest] ?? "Hold Walk-in",
  });
  if (!outcome.ok) {
    expect(outcome.reason).toBe("trip_full");
    return { accepted: false, real };
  }
  const lone = real.lone.map((id, at) => (at === step.guest ? outcome.bookingId : id));
  return { accepted: true, real: { ...real, lone } };
}

async function realState(db: AppDb, real: Real): Promise<State> {
  const known = [...real.party, ...real.lone.filter((id): id is string => id !== null)];
  const rows =
    known.length === 0
      ? []
      : await db
          .select({
            id: bookings.id,
            status: bookings.status,
            groupHoldUntil: bookings.groupHoldUntil,
            groupHoldExpiredAt: bookings.groupHoldExpiredAt,
          })
          .from(bookings)
          .where(inArray(bookings.id, known));
  const rowOf = (id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error(`booking ${id} vanished`);
    return row;
  };
  const partySeat = (id: string): PartySeat => {
    const row = rowOf(id);
    if (row.status === "cancelled") {
      if (!row.groupHoldExpiredAt) throw new Error(`party seat ${id} was cancelled, not expired`);
      return "expired";
    }
    if (row.status !== "booked")
      throw new Error(`party seat ${id} left the model as ${row.status}`);
    if (row.groupHoldUntil === null) return "paid";
    return row.groupHoldUntil.getTime() <= nowMs() ? "due" : "holding";
  };
  return {
    party: real.party.length === 0 ? null : real.party.map(partySeat),
    lone: real.lone.map((id) => id !== null && rowOf(id).status === "booked"),
  };
}

async function walkTheHolds() {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Hold model departure",
    startsAt: new Date(nowMs() + 72 * HOUR_MS),
    endsAt: new Date(nowMs() + 76 * HOUR_MS),
    capacity: BOAT_PLACES,
    priceCents: 10_000,
  });
  if (!trip) throw new Error("hold model departure not created");
  const world: World = { shopId: shop.id, tripId: trip.id };
  const start: State = { party: null, lone: LONE.map(() => false) };
  return walkEveryState<State, Step, Real>({
    db,
    start,
    startReal: { party: [], lone: LONE.map(() => null) },
    steps: enabledSteps,
    check: (state) =>
      expect(seatsHeld(state), JSON.stringify(state)).toBeLessThanOrEqual(BOAT_PLACES),
    take: async (inside, from, step) => {
      const expected = modelStep(from.state, step);
      const real = await realStep(inside, world, from.real, step);
      const trail = JSON.stringify({ state: from.state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, real.real), trail).toEqual(expected.state);
      expect(await heldSeatCounts(inside, world.shopId, world.tripId), trail).toEqual({
        aboard: seatsHeld(expected.state),
        divers: seatsHeld(expected.state),
      });
      return { accepted: expected.accepted, state: expected.state, real: real.real };
    },
  });
}

describe("a party's group hold, checked against a model in every reachable state", () => {
  it("lands whole or not at all, keeps a paid seat, and gives a seat whose hold ran out to the next sale or the hourly sweep", async () => {
    const walked = await walkTheHolds();

    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 9,
        "states": 37,
        "steps": 120,
      }
    `);
  }, 120_000);
});
