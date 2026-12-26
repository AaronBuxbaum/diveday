import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import {
  confirmBookingIdentity,
  createBooking,
  createBookingParty,
  splitBookingIdentity,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { activityEvents, bookings } from "@/db/schema/index";
import { seedDemo } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { claimPartySeat, issuePartySeatClaims } from "@/features/bookings/seat-claims/store";
import { repointHeldBooking } from "@/features/people/identity-repoint";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate, nowMs } from "@/lib/time/clock";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { insertPerson, insertShop, insertTrip } from "@/test/rows";

const HOUR_MS = 3_600_000;

async function deskOn(db: AppDb) {
  const shop = await insertShop(db, { name: "Reef", slug: "reef", timezone: "UTC" });
  const startsAt = new Date(nowMs() + 48 * HOUR_MS);
  const trip = await insertTrip(db, shop.id, {
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 8,
  });
  const boss = await insertPerson(db, shop.id, { fullName: "Boss", roles: ["owner"] });
  return { shopId: shop.id, tripId: trip.id, actorPersonId: boss.id };
}
type Desk = Awaited<ReturnType<typeof deskOn>>;

async function heldSeat(db: AppDb, { shopId, tripId, actorPersonId }: Desk) {
  const matched = await insertPerson(db, shopId, { fullName: "Jo Harbor" });
  const other = await insertPerson(db, shopId, { fullName: "Jo Harbor" });
  const seat = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    personId: matched.id,
    fromNameMatch: { typedName: "Jo Harbor" },
  });
  if (!seat.ok) throw new Error(seat.reason);
  return { ask: { shopId, bookingId: seat.bookingId, actorPersonId }, toPersonId: other.id };
}

const acts = {
  "claiming a party seat": async (db: AppDb, { shopId, tripId }: Desk) => {
    const party = await createBookingParty(db, [
      { actor: "public", shopId, tripId, fullName: "Orla Lead", email: "orla@example.com" },
      { actor: "public", shopId, tripId, fullName: "Milo Member" },
    ]);
    if (!party.ok) throw new Error(party.reason);
    const lead = mustExist(party.bookings[0], "the lead's seat");
    const [open] = await issuePartySeatClaims(db, { shopId, leadBookingId: lead.bookingId });
    const { bookingId, claim } = mustExist(open, "the member's seat");
    const { token } = mustExist(claim, "the member's claim link");
    return {
      bookingId,
      code: "seat_claimed" as const,
      act: (desk: AppDb) =>
        claimPartySeat(desk, { token, fullName: "Milo Reyes", email: "milo@example.com" }),
    };
  },
  "confirming a held seat": async (db: AppDb, desk: Desk) => {
    const { ask } = await heldSeat(db, desk);
    const act = (on: AppDb) => confirmBookingIdentity(on, ask);
    return { bookingId: ask.bookingId, code: "identity_confirmed" as const, act };
  },
  "splitting a held seat": async (db: AppDb, desk: Desk) => {
    const { ask } = await heldSeat(db, desk);
    const act = (on: AppDb) =>
      splitBookingIdentity(on, { ...ask, fullName: "Jo Harbor", adultAttested: true });
    return { bookingId: ask.bookingId, code: "identity_split" as const, act };
  },
  "re-pointing a held seat": async (db: AppDb, desk: Desk) => {
    const { ask, toPersonId } = await heldSeat(db, desk);
    const act = (on: AppDb) => repointHeldBooking(on, { ...ask, toPersonId });
    return { bookingId: ask.bookingId, code: "identity_repointed" as const, act };
  },
};

async function boatLeavingSoon(db: AppDb) {
  await seedDemo(db, "lean");
  const shop = mustExist(await getShopBySlug(db, "blue-mantis"), "the demo shop");
  const trip = mustExist(
    (await upcomingTripsWithCounts(db, shop.id)).find((row) =>
      row.title.startsWith("Two-Tank Reef — Molasses"),
    ),
    "the seeded boat",
  );
  const [boss] = await listStaff(db, shop.id);
  const [held, other] = await getTripRoster(db, shop.id, trip.id);
  const bookingId = mustExist(held, "a seat").booking.id;
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Jo Harbor" })
    .where(eq(bookings.id, bookingId));
  return {
    shopId: shop.id,
    tripId: trip.id,
    actorPersonId: mustExist(boss, "a staffer").person.id,
    bookingId,
    otherBookingId: mustExist(other, "another seat").booking.id,
  };
}

describePostgres("a confirm that waits for its seat while the boat boards", () => {
  it("lets a departure tap for another diver through", async () => {
    const pg = await postgresTestDb();
    const { shopId, tripId, actorPersonId, bookingId, otherBookingId } = await boatLeavingSoon(
      pg.db,
    );
    let confirming: Promise<unknown> | undefined;
    await pg.connect().transaction(async (tx) => {
      await tx.execute(sql`select id from bookings where id = ${bookingId} for update`);
      confirming = confirmBookingIdentity(pg.connect(), { shopId, bookingId, actorPersonId });
      confirming.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      const marked = recordRollCall(pg.connect(), {
        shopId,
        tripId,
        bookingId: otherBookingId,
        recordedByPersonId: actorPersonId,
        checkpoint: "departure",
        status: "not_boarded",
        source: "live",
      });
      marked.catch(() => undefined);
      const stillWaiting = new Promise((resolve) => setTimeout(resolve, 3_000, "still waiting"));
      expect(await Promise.race([marked, stillWaiting])).toMatchObject({ ok: true });
    });
    expect(await confirming).toBe(true);
  });
});

describePostgres("a call-off that holds the departure and then needs the seat", () => {
  it.each(Object.entries(acts))("never deadlocks with %s", async (_name, prepare) => {
    const pg = await postgresTestDb();
    const desk = await deskOn(pg.db);
    const { bookingId, code, act } = await prepare(pg.db, desk);
    let acting: Promise<unknown> | undefined;
    await pg.connect().transaction(async (tx) => {
      await tx.execute(sql`select id from trips where id = ${desk.tripId} for update`);
      acting = act(pg.connect());
      acting.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      await tx.execute(sql`select id from bookings where id = ${bookingId} for key share`);
    });
    await acting;
    const lines = await pg.db
      .select({ code: activityEvents.code })
      .from(activityEvents)
      .where(and(eq(activityEvents.tripId, desk.tripId), eq(activityEvents.code, code)));
    expect(lines).toHaveLength(1);
  });
});
