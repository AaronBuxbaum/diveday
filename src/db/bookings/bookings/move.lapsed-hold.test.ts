// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { groupOfFourOnABoatOfFour, HOLD_MS } from "@/db/trips/group-hold-lapse.test-support";
import { getTripRoster, heldSeatCounts } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { createBooking } from "./create";
import { expireGroupHolds } from "./holds";
import { listSeatMoveTargets, moveBooking, moveParty } from "./move";

const ctx = fileScopedShopContext();

describe("moving seats onto or off a boat whose group hold lapsed", () => {
  it("moves a diver onto the boat the list calls open, and lapses the holds it displaces", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx);
    const from = await insertTrip(db, shop.id);
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: from.id,
      fullName: "Ivy Mover",
    });
    if (!seat.ok) throw new Error("the diver to move was not seated");
    advanceClock(HOLD_MS);
    const targets = await listSeatMoveTargets(db, shop.id, from.id, nowDate(), 100);
    expect(targets.find((target) => target.id === trip.id)).toMatchObject({ seatsLeft: 4 });
    expect(
      await moveBooking(db, {
        shopId: shop.id,
        fromTripId: from.id,
        toTripId: trip.id,
        bookingId: seat.bookingId,
      }),
    ).toMatchObject({ ok: true });
    expect(await heldSeatCounts(db, shop.id, trip.id)).toEqual({ aboard: 1, divers: 1 });
  });

  it("moves a lapsed group together without letting go of the members already moved", async () => {
    const { db, shop } = ctx;
    const { trip, seatId } = await groupOfFourOnABoatOfFour(ctx);
    const to = await insertTrip(db, shop.id, { capacity: 4 });
    advanceClock(HOLD_MS);
    expect(
      await moveParty(db, {
        shopId: shop.id,
        fromTripId: trip.id,
        toTripId: to.id,
        leadBookingId: seatId,
      }),
    ).toMatchObject({ ok: true });
    expect(await expireGroupHolds(db)).toBe(0);
    expect(await getTripRoster(db, shop.id, to.id)).toHaveLength(4);
  });

  it("clears the deadline of the one seat staff move, and leaves the rest of the group due", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx);
    const companion = (await getTripRoster(db, shop.id, trip.id)).find(
      (row) => row.person.fullName === "Ben",
    );
    if (!companion) throw new Error("the companion was not seated");
    const seatId = companion.booking.id;
    const to = await insertTrip(db, shop.id, { capacity: 4 });
    expect(
      await moveBooking(db, {
        shopId: shop.id,
        fromTripId: trip.id,
        toTripId: to.id,
        bookingId: seatId,
      }),
    ).toMatchObject({ ok: true });
    const [moved] = await db.select().from(bookings).where(eq(bookings.id, seatId));
    expect(moved?.groupHoldUntil).toBeNull();
    advanceClock(HOLD_MS);
    expect(await expireGroupHolds(db)).toBe(3);
    expect(await getTripRoster(db, shop.id, to.id)).toHaveLength(1);
  });

  it("moves a group onto a boat another group's lapsed hold was filling", async () => {
    const first = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    const second = await groupOfFourOnABoatOfFour(ctx);
    expect(
      await moveParty(ctx.db, {
        shopId: ctx.shop.id,
        fromTripId: second.trip.id,
        toTripId: first.trip.id,
        leadBookingId: second.seatId,
      }),
    ).toMatchObject({ ok: true });
    expect(await first.taken()).toBe(4);
  });
});
