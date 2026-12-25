import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import { activityEvents, boardingObservations, bookings, tripsWithDeleted } from "@/db/schema";
import { heldSeatCounts } from "@/db/trips/trips-queries";
import { anonymizeDiver } from "@/features/records/anonymize";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import {
  dismissBoardingObservation,
  observationStanding,
  openBoardingObservationsByTrip,
  recordBoardingObservation,
  settleBoardingObservations,
  settleOpenBoardingObservations,
} from "./boarding-observations";
import { subscribeManifestEvents } from "./manifest-events";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000001";
const at = { shopId: "", tripId: "", bookingId: "", personId: "", staffId: "" };

beforeEach(async () => {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 30 * 60_000);
  const trip = await insertTrip(db, shop.id, {
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 4,
  });
  const diver = await insertPerson(db, shop.id, { fullName: "Dee Diver" });
  const staff = await insertStaff(db, shop.id, ["owner"], { fullName: "Sam Staff" });
  const seat = await insertBooking(db, {
    shopId: shop.id,
    tripId: trip.id,
    personId: diver.id,
    status: "no_show",
  });
  Object.assign(at, {
    shopId: shop.id,
    tripId: trip.id,
    bookingId: seat.id,
    personId: diver.id,
    staffId: staff.id,
  } satisfies typeof at);
});

type Tap = Parameters<typeof recordBoardingObservation>[1];
const tap = (over: Partial<Tap> = {}, db = ctx.db) =>
  recordBoardingObservation(db, {
    shopId: at.shopId,
    tripId: at.tripId,
    bookingId: at.bookingId,
    recordedByPersonId: at.staffId,
    ...over,
  });
async function tapped() {
  const said = await tap();
  if (!said.ok) throw new Error(`tap refused: ${said.reason}`);
  return said.observationId;
}
const settle = (over: Partial<Parameters<typeof settleBoardingObservations>[1]> = {}) =>
  settleBoardingObservations(ctx.db, { shopId: at.shopId, tripId: at.tripId, ...over });
const setTrip = (values: Partial<typeof tripsWithDeleted.$inferInsert>) =>
  ctx.db.update(tripsWithDeleted).set(values).where(eq(tripsWithDeleted.id, at.tripId));
const departedHoursAgo = (hours: number, length = 4) => {
  const startsAt = new Date(nowDate().getTime() - hours * HOUR_MS);
  return setTrip({ startsAt, endsAt: new Date(startsAt.getTime() + length * HOUR_MS) });
};
const fillTheBoat = async () => {
  const { aboard } = await heldSeatCounts(ctx.db, at.shopId, at.tripId, { awaited: false });
  for (let seat = aboard; seat < 4; seat += 1) {
    const person = await insertPerson(ctx.db, at.shopId);
    await insertBooking(ctx.db, { shopId: at.shopId, tripId: at.tripId, personId: person.id });
  }
};
const seatStatus = async () => {
  const [row] = await ctx.db.select().from(bookings).where(eq(bookings.id, at.bookingId));
  return row?.status;
};
const trail = () =>
  ctx.db
    .select({ code: activityEvents.code, params: activityEvents.params })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.bookingId, at.bookingId),
        inArray(activityEvents.code, [
          "booking_no_show_undone",
          "booking_no_show_undo_refused",
          "boarding_observation_dismissed",
        ]),
      ),
    )
    .orderBy(asc(activityEvents.occurredAt));

describe("who may say a diver is at the dock, and about which seat", () => {
  it("is only staff of this shop", async () => {
    const refused = { ok: false, reason: "staff_not_found" };
    expect(await tap({ recordedByPersonId: at.personId })).toEqual(refused);
    expect(await tap({ recordedByPersonId: NOBODY })).toEqual(refused);
  });

  it("is a seat on the departure the desk is working, or any when it names none", async () => {
    const missing = { ok: false, reason: "not_found" };
    expect(await tap({ bookingId: NOBODY })).toEqual(missing);
    expect(await tap({ tripId: NOBODY })).toEqual(missing);
    expect(await tap({ tripId: undefined })).toMatchObject({ ok: true, tripId: at.tripId });
  });

  it("is never an erased diver", async () => {
    await anonymizeDiver(ctx.db, {
      shopId: at.shopId,
      personId: at.personId,
      actorPersonId: at.staffId,
    });
    expect(await tap()).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("two taps landing at the same moment", () => {
  const racing = (over: Partial<typeof boardingObservations.$inferInsert>) => {
    const id = randomUUID();
    const arrive = (tx: DbExecutor) =>
      tx.insert(boardingObservations).values({
        id,
        shopId: at.shopId,
        tripId: at.tripId,
        bookingId: at.bookingId,
        clientKey: randomUUID(),
        recordedByPersonId: at.staffId,
        ...over,
      });
    return { id, db: withRacingStatement(ctx.db, /insert into "boarding_observations"/, arrive) };
  };

  it("are one sighting, whether the same tap or another staffer's", async () => {
    const clientKey = randomUUID();
    const other = await insertStaff(ctx.db, at.shopId, ["divemaster"]);
    for (const over of [{ clientKey }, { recordedByPersonId: other.id }]) {
      await ctx.db.delete(boardingObservations);
      const { id, db } = racing(over);
      expect(await tap({ clientKey }, db)).toEqual({
        ok: true,
        observationId: id,
        tripId: at.tripId,
        bookingId: at.bookingId,
        replay: true,
      });
    }
  });
});

describe("what a pass over a departure writes", () => {
  it("names who saw the diver, and refreshes open manifests once the seat is back", async () => {
    let told = 0;
    const stop = subscribeManifestEvents(at.shopId, at.tripId, () => {
      told += 1;
    });
    const id = await tapped();
    const open = await openBoardingObservationsByTrip(ctx.db, at.shopId, [at.tripId]);
    expect(open.get(at.tripId)).toMatchObject([{ id, state: "pending", conflict: null }]);
    expect(await settle()).toEqual({
      ok: true,
      settled: [{ observationId: id, bookingId: at.bookingId, state: "applied", conflict: null }],
    });
    expect(told).toBe(1);
    await settle();
    stop();
    expect(told).toBe(1);
    expect(await seatStatus()).toBe("booked");
    expect(await trail()).toEqual([
      { code: "booking_no_show_undone", params: { actor: "Sam Staff", diver: "Dee Diver" } },
    ]);
    expect(await observationStanding(ctx.db, at.shopId, id)).toEqual({
      state: "applied",
      conflict: null,
    });
  });

  it("writes one line for each reason however often it looks, and refreshes nothing", async () => {
    let told = 0;
    const stop = subscribeManifestEvents(at.shopId, at.tripId, () => {
      told += 1;
    });
    await fillTheBoat();
    const id = await tapped();
    await settle();
    await settle();
    stop();
    expect(told).toBe(0);
    expect(await trail()).toEqual([
      {
        code: "booking_no_show_undo_refused",
        params: { actor: "Sam Staff", diver: "Dee Diver", reason: "trip_full" },
      },
    ]);
    const standing = { state: "conflict", conflict: "trip_full" };
    expect(await observationStanding(ctx.db, at.shopId, id)).toEqual(standing);
    expect(await observationStanding(ctx.db, NOBODY, id)).toBeNull();
    const open = await openBoardingObservationsByTrip(ctx.db, at.shopId, [at.tripId]);
    expect(open.get(at.tripId)).toMatchObject([{ id, personName: "Dee Diver", ...standing }]);
    expect(await openBoardingObservationsByTrip(ctx.db, at.shopId, [])).toEqual(new Map());
    await setTrip(calledOffColumns());
    await settle();
    expect((await trail()).map(({ params }) => params)).toMatchObject([
      { reason: "trip_full" },
      { reason: "trip_cancelled" },
    ]);
  });

  it("closes a sighting whose seat somebody already took back, though the boat is full", async () => {
    const id = await tapped();
    await ctx.db.update(bookings).set({ status: "booked" }).where(eq(bookings.id, at.bookingId));
    await fillTheBoat();
    expect(await settle()).toMatchObject({ settled: [{ state: "applied" }] });
    expect(await observationStanding(ctx.db, at.shopId, id)).toMatchObject({ state: "applied" });
    expect(await trail()).toEqual([]);
  });

  it("puts a diver on a boat that has sailed only when somebody at the desk asks", async () => {
    await tapped();
    await departedHoursAgo(2);
    expect(await settle({ by: "automatic" })).toMatchObject({
      settled: [{ state: "conflict", conflict: "boat_left" }],
    });
    expect(await seatStatus()).toBe("no_show");
    expect(await settle({ by: "desk" })).toMatchObject({ settled: [{ state: "applied" }] });
    expect(await seatStatus()).toBe("booked");
  });

  it("cannot put anybody on a deleted departure", async () => {
    await tapped();
    await setTrip({ deletedAt: nowDate() });
    expect(await settle()).toMatchObject({
      settled: [{ state: "conflict", conflict: "seat_cancelled" }],
    });
  });
});

describe("a departure another writer holds", () => {
  const held = (error: Error) =>
    new Proxy(ctx.db, {
      get: (target, property) =>
        property === "transaction" ? () => Promise.reject(error) : Reflect.get(target, property),
    });
  const lockRefused = () => Object.assign(new Error("lock timeout"), { code: "55P03" });
  const departure = () => ({ shopId: at.shopId, tripId: at.tripId });

  it("is left for a later pass, and any other failure is raised", async () => {
    await ctx.db.delete(boardingObservations);
    await tapped();
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const answers = [
      await settleBoardingObservations(held(lockRefused()), departure()),
      await settleOpenBoardingObservations(held(lockRefused())),
    ];
    const lines = logged.mock.calls.flat().join();
    logged.mockRestore();
    expect(answers).toEqual([
      { ok: false, reason: "busy" },
      { departures: 1, applied: 0, busy: 1 },
    ]);
    expect(lines).toContain("boarding_observation.settle_deferred");
    const broken = settleBoardingObservations(held(new Error("gone")), departure());
    await expect(broken).rejects.toThrow("gone");
  });

  it("is waited for a second right after the tap, and five on any other write", async () => {
    const bounds: string[] = [];
    const bound = sql`current_setting('lock_timeout')`.mapWith(asText);
    const reading = (statement: RegExp) =>
      withRacingStatement(ctx.db, statement, async (tx) => {
        const [row] = await tx.select({ bound }).from(tripsWithDeleted).limit(1);
        bounds.push(row?.bound ?? "unread");
      });
    await tap({}, reading(/insert into "boarding_observations"/));
    for (const wait of ["brief", undefined] as const)
      await settleBoardingObservations(reading(/for no key update/), { ...departure(), wait });
    expect(bounds).toEqual(["5s", "1s", "5s"]);
  });
});

describe("the sweep over every departure", () => {
  const sweep = () => settleOpenBoardingObservations(ctx.db);

  it("counts the departures it settled and the seats it gave back", async () => {
    await ctx.db.delete(boardingObservations);
    await tapped();
    expect(await sweep()).toEqual({ departures: 1, applied: 1, busy: 0 });
    expect(await sweep()).toEqual({ departures: 0, applied: 0, busy: 0 });
  });

  it("leaves a boat already home, and a sighting no seat could settle", async () => {
    await ctx.db.delete(boardingObservations);
    await tapped();
    await departedHoursAgo(48);
    expect(await sweep()).toEqual({ departures: 0, applied: 0, busy: 0 });
    await departedHoursAgo(2);
    expect(await sweep()).toEqual({ departures: 1, applied: 0, busy: 0 });
    expect(await sweep()).toEqual({ departures: 0, applied: 0, busy: 0 });
  });

  it("keeps trying for a diver who waits on a full boat", async () => {
    await ctx.db.delete(boardingObservations);
    await fillTheBoat();
    await tapped();
    for (const _pass of [1, 2])
      expect(await sweep()).toEqual({ departures: 1, applied: 0, busy: 0 });
  });
});

describe("setting a sighting aside", () => {
  it("takes one staffer's word once, and says whose", async () => {
    const id = await tapped();
    const dismiss = (actorPersonId: string) =>
      dismissBoardingObservation(ctx.db, {
        shopId: at.shopId,
        tripId: at.tripId,
        observationId: id,
        actorPersonId,
      });
    expect(await dismiss(at.personId)).toBe(false);
    expect(await dismiss(NOBODY)).toBe(false);
    expect(await dismiss(at.staffId)).toBe(true);
    expect(await dismiss(at.staffId)).toBe(false);
    expect(await trail()).toEqual([
      {
        code: "boarding_observation_dismissed",
        params: { actor: "Sam Staff", diver: "Dee Diver" },
      },
    ]);
    expect(await observationStanding(ctx.db, at.shopId, id)).toEqual({
      state: "dismissed",
      conflict: null,
    });
  });
});
