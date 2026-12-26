import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { notificationSendQueue, tripsWithDeleted } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { drainNotificationRetries, sendNotification } from "./notifications";

const ctx = fileScopedShopContext();
const TO = "back-on-retry@example.com";

async function drainedAfter(change: Partial<typeof tripsWithDeleted.$inferInsert>) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 48 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Back On Two-Tank",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 8,
  });
  if (!trip) throw new Error("test trip could not be created");
  const party = await createBookingParty(db, [
    { actor: "staff", shopId: shop.id, tripId: trip.id, fullName: "Rae Retry", email: TO },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const throttled = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
  await sendNotification(
    db,
    {
      kind: "trip_back_on",
      seatId: party.bookings[0].bookingId,
      tripId: trip.id,
      shopId: shop.id,
      to: TO,
      locale: "en-US",
      diverName: "Rae Retry",
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt,
      timezone: shop.timezone,
      tripUrl: "https://dive.day/s/shop/trips/abc",
      backOnAt: nowDate(),
    },
    throttled.provider,
  );
  await db
    .update(notificationSendQueue)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(notificationSendQueue.shopId, shop.id));
  await db
    .update(tripsWithDeleted)
    .set({ title: trip.title, ...change })
    .where(and(eq(tripsWithDeleted.id, trip.id), eq(tripsWithDeleted.shopId, shop.id)));
  const drained = fakeEmail();
  await drainNotificationRetries(db, { provider: drained.provider, now: nowDate() });
  const [row] = await db
    .select({ errorCode: notificationSendQueue.errorCode })
    .from(notificationSendQueue)
    .where(eq(notificationSendQueue.shopId, shop.id));
  return { sent: drained.sent.filter((n) => "to" in n && n.to === TO), row };
}

const tomorrowNine = () => new Date(nowDate().getTime() + 50 * HOUR_MS);

it("sends a waiting back-on message while it is still true", async () => {
  expect((await drainedAfter({})).sent).toHaveLength(1);
});

it.each([
  ["called off again", { status: "cancelled" as const, cancelledAt: new Date(0) }],
  ["put on a conditions hold", { conditionsHold: true }],
  [
    "moved to another time",
    { startsAt: tomorrowNine(), endsAt: new Date(tomorrowNine().getTime() + 4 * HOUR_MS) },
  ],
])("drops it once the departure is %s", async (_why, change) => {
  const { sent, row } = await drainedAfter(change);
  expect(sent).toEqual([]);
  expect(row?.errorCode).toBe("stale_departure");
});
