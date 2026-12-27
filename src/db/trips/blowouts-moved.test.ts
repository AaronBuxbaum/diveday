import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import { moveBooking } from "@/db/bookings/bookings";
import { tripBlowoutDivers } from "@/db/schema";
import { notificationIdempotencyKey } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { weatherCallsInWindow } from "./blowouts";
import { HOUR, ORIGIN } from "./blowouts.test-support";
import { blowoutState, callOffsMidSend, toldAbout } from "./blowouts-mid-send.test-support";

const ctx = fileScopedShopContext({ realShop: true });
const { departure, calledOffWhile, secondDiverMoved } = callOffsMidSend(ctx);
const { unsentOnDay, recordOf } = blowoutState(ctx);

beforeEach(() => {
  vi.stubEnv("APP_HOST", ORIGIN);
});

it.each(["pending", "sending", "sent", "failed", "queued", "no_email"] as const)(
  "refunds and tells a diver moved off a blown-out boat (first message %s) when the new boat is blown out too",
  async (first) => {
    const other = await departure("Wreck");
    const { tripId, call, retry, sent, sms, held } = await calledOffWhile(
      secondDiverMoved(other.id),
    );
    const [kept] = await held();
    if (!kept) throw new Error("no fare was kept");
    const told = first === "sent" ? nowDate() : null;
    await ctx.db
      .update(tripBlowoutDivers)
      .set({ messageStatus: first, notifiedAt: told, textedAt: told })
      .where(eq(tripBlowoutDivers.bookingId, kept));
    const onReef = async () => {
      const diver = (await recordOf(tripId)).divers.find((row) => row.bookingId === kept);
      return diver && [diver.messageStatus, diver.notifiedAt, diver.textedAt, diver.offeredTrips];
    };
    const before = await onReef();
    const texts = sms.sent.length;

    await call(other.id);
    const [onWreck, ...others] = (await recordOf(other.id)).divers;
    expect(others).toEqual([]);
    expect(onWreck).toMatchObject({ bookingId: kept, messageStatus: "sent" });
    expect(await held()).toEqual([]);
    expect(toldAbout(sent, kept).map((mail) => [mail.tripTitle, mail.paymentStory])).toEqual([
      ["Wreck", "refunded"],
    ]);
    expect(sms.sent).toHaveLength(texts + 1);
    expect([await unsentOnDay(tripId), await unsentOnDay(other.id)]).toEqual([0, 0]);
    expect(await onReef()).toEqual(before);

    for (const again of [call, retry]) {
      await again(other.id);
      await again(tripId);
    }
    expect(toldAbout(sent, kept)).toHaveLength(1);
    expect(sms.sent).toHaveLength(texts + 1);
  },
);

it("sends the second boat's email under a key of its own, and counts the diver and the money once", async () => {
  const other = await departure("Wreck");
  const { tripId, follower, call, sent } = await calledOffWhile(async () => {});
  const moved = await moveBooking(ctx.db, {
    shopId: ctx.shop.id,
    fromTripId: tripId,
    toTripId: other.id,
    bookingId: follower,
  });
  if (!moved.ok) throw new Error(moved.reason);

  await call(other.id);
  const mails = toldAbout(sent, follower);
  expect(mails.map((mail) => [mail.tripTitle, mail.paymentStory])).toEqual([
    ["Reef", "refunded"],
    ["Wreck", "refunded"],
  ]);
  expect(new Set(mails.map(notificationIdempotencyKey)).size).toBe(2);

  const now = nowDate();
  const window = {
    startUtc: now,
    endUtc: new Date(now.getTime() + 48 * HOUR),
    timeZone: ctx.shop.timezone,
  };
  expect(await weatherCallsInWindow(ctx.db, ctx.shop.id, window)).toMatchObject({
    departures: 2,
    divers: 2,
    refundedCents: 24_000,
  });
});

it("tells a diver only about the new boat when both are called off before the first message reaches them", async () => {
  const other = await departure("Wreck");
  const { sent, sms, held } = await calledOffWhile(async (at) => {
    await secondDiverMoved(other.id)(at);
    const outcome = await at.call(other.id);
    if (!outcome.ok) throw new Error(outcome.reason);
  });
  expect(await held()).toEqual([]);
  const [onWreck] = (await recordOf(other.id)).divers;
  if (!onWreck) throw new Error("not on the new boat's record");
  expect(toldAbout(sent, onWreck.bookingId).map((mail) => mail.tripTitle)).toEqual(["Wreck"]);
  expect(sms.sent).toHaveLength(2);
  expect(onWreck.messageStatus).toBe("sent");
});
