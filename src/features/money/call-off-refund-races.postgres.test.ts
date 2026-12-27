import { and, count, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  moveBooking,
  restoreBooking,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  divesSpent,
  givePackage,
  moneyShop,
  owedSeat,
  paidSeat,
  stripe,
} from "@/db/money/money-races.test-support";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingsForShopCancelledTrip,
} from "@/db/money/refunds";
import { bookings, paymentOperationIntents, tripsWithDeleted } from "@/db/schema";
import { reinstateTrip, setTripStatus } from "@/db/trips/trips";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { record } from "@/test/narrow";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { insertTrip } from "@/test/rows";
import { refundCancelledSeat, refundOwedCancellationByCard } from "./owed-cancellation-refunds";

const DIVES = 2;
const CARDS = [
  { to: "refunds", card: "takes" },
  { to: "refuses", card: "refuses" },
] as const;

type Seat = { shopId: string; bookingId: string };

async function refundsClaimed(db: AppDb, seat: Seat) {
  const [claims] = await db
    .select({ n: count() })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, seat.shopId),
        eq(paymentOperationIntents.bookingId, seat.bookingId),
        eq(paymentOperationIntents.kind, "refund"),
      ),
    );
  return claims?.n ?? 0;
}

async function standing(db: AppDb, seat: Seat) {
  const [row] = await db
    .select({
      seat: bookings.status,
      trip: tripsWithDeleted.status,
      owed: bookings.cancellationRefundOwedAt,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.id, seat.bookingId));
  if (!row) throw new Error("the seat is gone");
  return row;
}

async function calledOff<World extends { shopId: string; tripId: string }>(
  db: AppDb,
  world: World,
) {
  await setTripStatus(db, { ...world, status: "cancelled" });
  return world;
}

async function packageSeat(db: AppDb) {
  const shop = await moneyShop(db);
  const trip = await shop.trip("Reef", { plannedDives: DIVES });
  const person = await shop.diver("ana");
  await givePackage(db, shop, person.id, DIVES);
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.shopId,
    tripId: trip.id,
    personId: person.id,
  });
  if (!booked.ok) throw new Error(booked.reason);
  return calledOff(db, {
    shopId: shop.shopId,
    staffId: shop.staffId,
    tripId: trip.id,
    bookingId: booked.bookingId,
  });
}

const reinstate = async (db: AppDb, w: { shopId: string; tripId: string; staffId: string }) =>
  (await reinstateTrip(db, { ...w, actorPersonId: w.staffId })).ok;

const WAYS_BACK = {
  "the cancel's own refund meets the undo": {
    makeWorld: async (db: AppDb) => {
      const world = await paidSeat(db);
      await cancelBooking(db, world.shopId, world.bookingId);
      return { ...world, otherTripId: "" };
    },
    refund: (db: AppDb, w: Seat, card: ReturnType<typeof stripe>) =>
      refundCancelledSeat(db, { ...w, by: "shop" }, card.provider),
    goesBack: async (db: AppDb, w: Seat) =>
      (await restoreBooking(db, w.shopId, w.bookingId)) === "restored",
  },
  "the owed list's refund meets the undo": {
    makeWorld: async (db: AppDb) => ({ ...(await owedSeat(db)), otherTripId: "" }),
    refund: (db: AppDb, w: Seat, card: ReturnType<typeof stripe>) =>
      refundOwedCancellationByCard(db, w, card.provider),
    goesBack: async (db: AppDb, w: Seat) =>
      (await restoreBooking(db, w.shopId, w.bookingId)) === "restored",
  },
  "the call-off's refunds meet the reinstate": {
    makeWorld: async (db: AppDb) => ({
      ...(await calledOff(db, await paidSeat(db))),
      otherTripId: "",
    }),
    refund: (db: AppDb, w: Seat & { tripId: string }, card: ReturnType<typeof stripe>) =>
      refundBookingsForShopCancelledTrip(db, w, card.provider),
    goesBack: reinstate,
  },
  "the call-off's refunds meet a move to another departure": {
    makeWorld: async (db: AppDb) => {
      const world = await calledOff(db, await paidSeat(db));
      const other = await insertTrip(db, world.shopId, { title: "Wreck" });
      return { ...world, otherTripId: other.id };
    },
    refund: (db: AppDb, w: Seat & { tripId: string }, card: ReturnType<typeof stripe>) =>
      refundBookingsForShopCancelledTrip(db, w, card.provider),
    goesBack: async (db: AppDb, w: Seat & { tripId: string; otherTripId: string }) =>
      (
        await moveBooking(db, {
          shopId: w.shopId,
          fromTripId: w.tripId,
          toTripId: w.otherTripId,
          bookingId: w.bookingId,
        })
      ).ok,
  },
};

describePostgres("a cancel's refund under every interleaving", () => {
  it.each(
    Object.entries(WAYS_BACK).flatMap(([name, way]) =>
      CARDS.map((card) => ({ name, way, ...card })),
    ),
  )("$name, and the card $card it: a seat that sails keeps its fare", async ({ way, to }) => {
    const pg = await postgresTestDb();
    const seen = new Set<string>();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: async (db) => ({ ...(await way.makeWorld(db)), card: stripe(to) }),
      paused: (db, w) => way.refund(db, w, w.card),
      meanwhile: [
        async (db, w) => ({
          back: await way.goesBack(db, w),
          claimed: await refundsClaimed(db, w),
        }),
      ],
      check: async (db, w, { meanwhile }) => {
        const { back, claimed } = record(meanwhile[0]);
        const total = await refundsClaimed(db, w);
        if (total > 0) seen.add("refund");
        if (back) seen.add("back");
        const now = await standing(db, w);
        if (!back) return `the seat did not go back: ${JSON.stringify(now)}`;
        if (total !== claimed) return "refunded a seat that was already back on a boat";
        return now.owed ? "a seat on a boat reads as owed a refund" : null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...seen].sort()).toEqual(["back", "refund"]);
  });

  it.each([
    {
      name: "the call-off's refunds",
      give: (db: AppDb, w: Seat & { tripId: string }) =>
        refundBookingsForShopCancelledTrip(db, w, stripe().provider),
    },
    { name: "the call-off's queue", give: queueBookingRefundOnShopCancellation },
  ])("spends a prepaid dive once more when a reinstate meets $name", async ({ give }) => {
    const pg = await postgresTestDb();
    for (const order of ["give", "reinstate"] as const) {
      const seen = new Set<string>();
      const walk = await interruptAtEveryStatement(pg, {
        makeWorld: packageSeat,
        paused: async (db, w) => (order === "give" ? give(db, w) : reinstate(db, w)),
        meanwhile: [async (db, w) => (order === "give" ? reinstate(db, w) : give(db, w))],
        check: async (db, w) => {
          const { trip } = await standing(db, w);
          seen.add(trip);
          const [spent] = await divesSpent(db, w.shopId, [w.bookingId]);
          return spent === DIVES ? null : `a seat on a ${trip} trip holds ${spent} dives`;
        },
      });
      expect(walk.broken).toEqual([]);
      expect([...seen]).toEqual(["scheduled"]);
    }
  });

  it("spends no prepaid dive on a seat the diver gave up as the trip came back", async () => {
    const pg = await postgresTestDb();
    const seen = new Set<string>();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: async (db) => {
        const world = await packageSeat(db);
        await queueBookingRefundOnShopCancellation(db, world);
        return world;
      },
      paused: (db, w) => reinstate(db, w),
      meanwhile: [selfCancelBooking],
      check: async (db, w, { meanwhile }) => {
        if (record(meanwhile[0]).ok) seen.add("gave up");
        const now = await standing(db, w);
        seen.add(now.trip);
        const [spent] = await divesSpent(db, w.shopId, [w.bookingId]);
        return now.seat === "cancelled" && spent === 0
          ? null
          : `a ${now.seat} seat holds ${spent} dives`;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...seen].sort()).toEqual(["gave up", "scheduled"]);
  });
});
