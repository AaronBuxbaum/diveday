import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import { cancelBooking, selfCancelBooking } from "@/db/bookings/bookings";
import { tripsWithDeleted } from "@/db/schema";
import { refundCancelledSeat } from "@/features/money/owed-cancellation-refunds";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { ORIGIN } from "./blowouts.test-support";
import { blowoutState, callOffsMidSend, toldAbout } from "./blowouts-mid-send.test-support";
import { setTripStatus } from "./trips";

const ctx = fileScopedShopContext({ realShop: true });
const { departure, calledOffWhile, reinstated, secondDiverMoved } = callOffsMidSend(ctx);
const { unsentOnDay, recordOf, messageOf, messageIs } = blowoutState(ctx);

beforeEach(() => {
  vi.stubEnv("APP_HOST", ORIGIN);
});

it("tells a diver nothing when their boat is back on, then refunds and tells them if it is called off again", async () => {
  const { tripId, call, sent, sms, held } = await calledOffWhile(reinstated);
  const [kept, ...others] = await held();
  if (!kept) throw new Error("no fare was kept");
  expect(others).toEqual([]);
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(sms.sent).toHaveLength(1);

  await call(tripId);
  expect(await held()).toEqual([]);
  expect(toldAbout(sent, kept).map((mail) => mail.paymentStory)).toEqual(["refunded"]);
  expect(sms.sent).toHaveLength(2);
});

it("tells a moved diver nothing about the old boat, and refunds and tells them if the new one is called off", async () => {
  const other = await departure("Wreck");
  const { tripId, call, sent, sms, held } = await calledOffWhile(secondDiverMoved(other.id));
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(sms.sent).toHaveLength(1);
  const old = await recordOf(tripId);
  expect(old.divers.map((diver) => diver.messageStatus)).toEqual(["sent"]);
  expect(old.unsent).toBe(0);
  expect(await unsentOnDay(tripId)).toBe(0);

  await call(other.id);
  expect(await held()).toEqual([]);
  expect(toldAbout(sent, kept).map((mail) => mail.tripTitle)).toEqual(["Wreck"]);
});

it.each(["pending", "failed", "sending"] as const)(
  "refuses to retry a %s message once the boat is back on, and offers no retry",
  async (messageStatus) => {
    const { tripId, retry, sent, sms, held } = await calledOffWhile(reinstated);
    const [kept] = await held();
    if (!kept) throw new Error("no fare was kept");
    if (messageStatus !== "pending") await messageIs(kept, messageStatus);
    expect((await recordOf(tripId)).unsent).toBe(0);
    expect(await unsentOnDay(tripId)).toBe(0);

    expect(await retry(tripId)).toEqual({ ok: false, reason: "trip_scheduled" });
    const [trip] = await ctx.db
      .select({ status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, tripId));
    expect(trip?.status).toBe("scheduled");
    expect(await held()).toEqual([kept]);
    expect(toldAbout(sent, kept)).toEqual([]);
    expect(sms.sent).toHaveLength(1);
    expect(await messageOf(kept)).toBe(messageStatus);
  },
);

it("retries only the divers still on a boat that is still off, and offers it while one is untold", async () => {
  const { db, shop } = ctx;
  const { tripId, call, retry, sent, held } = await calledOffWhile(reinstated);
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await call(tripId);
  await messageIs(kept, "failed");
  expect((await recordOf(tripId)).unsent).toBe(1);
  expect(await unsentOnDay(tripId)).toBe(1);

  expect(await retry(tripId)).toMatchObject({ ok: true, resumed: true, sent: 1 });
  expect(toldAbout(sent, kept)).toHaveLength(2);
  expect((await recordOf(tripId)).unsent).toBe(0);

  await messageIs(kept, "failed");
  await cancelBooking(db, shop.id, kept);
  expect((await recordOf(tripId)).unsent).toBe(0);
  expect(await unsentOnDay(tripId)).toBe(0);
  await retry(tripId);
  expect(await messageOf(kept)).toBe("failed");
  expect(toldAbout(sent, kept)).toHaveLength(2);
});

it("leaves a diver who canceled past the window alone when the trip is called off again", async () => {
  const { db, shop } = ctx;
  const { tripId, call, sent, held } = await calledOffWhile(reinstated);
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await db
    .update(tripsWithDeleted)
    .set({ cancellationWindowHours: 48 })
    .where(eq(tripsWithDeleted.id, tripId));
  expect((await selfCancelBooking(db, { shopId: shop.id, bookingId: kept })).ok).toBe(true);
  expect(
    await refundCancelledSeat(
      db,
      { shopId: shop.id, bookingId: kept, by: "diver" },
      fakeCheckout(),
    ),
  ).toEqual({ status: "forfeit" });

  await call(tripId);
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(await held()).toEqual([kept]);
  const record = await recordOf(tripId);
  expect(record.unsent).toBe(0);
  expect(record.divers.map((diver) => diver.bookingId)).not.toContain(kept);
});

it("never tells a moved diver the old boat is off when the old call is worked again", async () => {
  const other = await departure("Wreck");
  const { tripId, call, retry, sent, held } = await calledOffWhile(secondDiverMoved(other.id));
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await setTripStatus(ctx.db, {
    shopId: ctx.shop.id,
    tripId: other.id,
    status: "cancelled",
  });
  await call(tripId);
  await retry(tripId);
  expect(toldAbout(sent, kept)).toEqual([]);
});
