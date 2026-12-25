import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityEvents, bookings, checkoutsOfEitherPurpose } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import { createBooking } from "./create";
import { moveBooking } from "./move";

const ctx = fileScopedShopContext();

async function snorkelerToMove() {
  const { db, shop } = ctx;
  const from = await insertTrip(db, shop.id, { snorkelerPriceCents: 4_000 });
  const to = await insertTrip(db, shop.id, { snorkelerPriceCents: 4_000 });
  const [staff] = await listStaff(db, shop.id);
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: from.id,
    participantType: "snorkeler",
    fullName: "Sol Marin",
  });
  if (!staff || !seat.ok) throw new Error("setup seat failed");
  const move = () =>
    moveBooking(db, {
      shopId: shop.id,
      fromTripId: from.id,
      toTripId: to.id,
      bookingId: seat.bookingId,
      actorPersonId: staff.person.id,
    });
  const noShow = (turnedAwayAt: Date | null) =>
    db
      .update(bookings)
      .set({
        status: "no_show",
        turnedAwayAt,
        turnedAwayReason: turnedAwayAt ? "waiver" : null,
      })
      .where(eq(bookings.id, seat.bookingId));
  const lineLeftBehind = async () => {
    const [line] = await db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(and(eq(activityEvents.tripId, from.id), eq(activityEvents.code, "seat_moved_away")));
    return line?.params;
  };
  return { db, shop, from, bookingId: seat.bookingId, move, noShow, lineLeftBehind };
}

describe("the line a moved seat leaves on its old departure", () => {
  it("says nothing of a turn-away for a seat that was simply booked", async () => {
    const { move, lineLeftBehind } = await snorkelerToMove();
    expect(await move()).toMatchObject({ ok: true });
    expect(await lineLeftBehind()).not.toHaveProperty("turnedAway");
  });

  it("says the desk turned the diver away when it did", async () => {
    const { move, noShow, lineLeftBehind } = await snorkelerToMove();
    await noShow(nowDate());
    expect(await move()).toMatchObject({ ok: true });
    expect(await lineLeftBehind()).toMatchObject({ diver: "Sol Marin", turnedAway: "yes" });
  });

  it("is not written for a no-show nobody turned away, who does not move", async () => {
    const { move, noShow, lineLeftBehind } = await snorkelerToMove();
    await noShow(null);
    expect(await move()).toEqual({ ok: false, reason: "not_movable" });
    expect(await lineLeftBehind()).toBeUndefined();
  });
});

it("closes the unpaid checkout that quoted the old departure's price", async () => {
  const { db, shop, from, bookingId, move } = await snorkelerToMove();
  const checkout = await openSeatCheckout(db, {
    shopId: shop.id,
    tripId: from.id,
    bookingIds: [bookingId],
    cents: 4_000,
    isDeposit: false,
    accountId: "acct_test",
    sessionId: "cs_old_price",
    paymentIntentId: "pi_old_price",
  });
  expect(checkout.status).toBe("pending");
  expect(await move()).toMatchObject({ ok: true });
  const [after] = await db
    .select({ status: checkoutsOfEitherPurpose.status })
    .from(checkoutsOfEitherPurpose)
    .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
  expect(after?.status).toBe("expired");
});
