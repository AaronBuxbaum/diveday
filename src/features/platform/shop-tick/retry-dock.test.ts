import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { drainNotificationRetries, sendNotification } from "@/db/messages/notifications";
import { notificationSendQueue, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { HOUR_MS, MINUTE_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { sampleNotification } from "@/test/notification-samples";

const ctx = fileScopedShopContext({ realShop: true });
const BOOKED = "2026-07-21T20:00:10.000Z";
const SAME_EVENING = "2026-07-22T00:00:00.000Z";
const SAILS = new Date("2026-07-22T12:00:00.000Z");
const TO = "nora@reef-divers.net";
const throttled = () =>
  fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" }).provider;

async function pass(iso: string, provider: NotificationProvider) {
  vi.stubEnv("DIVEDAY_CLOCK", iso);
  return drainNotificationRetries(ctx.db, { now: new Date(iso), provider });
}

async function queuedForTomorrow(
  kind: "booking_confirmation" | "trip_going" | "waiver_request" | "booking_handoff",
) {
  const { db, shop } = ctx;
  vi.stubEnv("DIVEDAY_CLOCK", BOOKED);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Morning Two-Tank",
    startsAt: SAILS,
    endsAt: new Date(SAILS.getTime() + 4 * HOUR_MS),
    capacity: 6,
  });
  if (!trip) throw new Error("no trip");
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: TO,
  });
  if (!seat.ok) throw new Error(seat.reason);
  const about = { shopId: shop.id, to: TO };
  const expiresAt = new Date(SAILS.getTime() + 24 * HOUR_MS);
  const messages = {
    booking_confirmation: {
      ...sampleNotification("booking_confirmation"),
      ...about,
      bookingId: seat.bookingId,
      startsAt: SAILS,
    },
    trip_going: {
      ...sampleNotification("trip_going"),
      ...about,
      seatId: seat.bookingId,
      tripId: trip.id,
      startsAt: SAILS,
    },
    waiver_request: {
      ...sampleNotification("waiver_request"),
      ...about,
      bookingId: seat.bookingId,
      expiresAt,
    },
    booking_handoff: {
      ...sampleNotification("booking_handoff"),
      ...about,
      bookingId: seat.bookingId,
      expiresAt,
    },
  };
  await sendNotification(db, messages[kind], throttled());
  return async (change: Partial<typeof tripsWithDeleted.$inferInsert>) => {
    await db
      .update(tripsWithDeleted)
      .set({ title: trip.title, ...change })
      .where(eq(tripsWithDeleted.id, trip.id));
    const working = fakeEmail();
    await pass(SAME_EVENING, working.provider);
    const [row] = await db.select().from(notificationSendQueue);
    return [working.sent.length, row?.errorCode];
  };
}

const CALLED_OFF = { status: "cancelled", cancelledAt: new Date(BOOKED) } as const;
const HOUR_EARLIER = { startsAt: new Date(SAILS.getTime() - HOUR_MS) };

describe("a message about tomorrow's boat that is tried again the same evening", () => {
  it.each(["booking_confirmation", "trip_going", "waiver_request", "booking_handoff"] as const)(
    "%s goes out while the boat is still on",
    async (kind) => {
      const evening = await queuedForTomorrow(kind);
      expect(await evening({})).toEqual([1, null]);
    },
  );

  it.each([
    ["booking_confirmation", "called off", CALLED_OFF],
    ["trip_going", "called off", CALLED_OFF],
    ["waiver_request", "called off", CALLED_OFF],
    ["booking_handoff", "called off", CALLED_OFF],
    ["booking_confirmation", "moved an hour earlier", HOUR_EARLIER],
    ["trip_going", "moved an hour earlier", HOUR_EARLIER],
    ["trip_going", "put back on hold", { conditionsHold: true }],
  ] as const)("%s is dropped once the boat is %s", async (kind, _what, change) => {
    const evening = await queuedForTomorrow(kind);
    expect(await evening(change)).toEqual([0, "stale_departure"]);
  });

  it("still confirms a seat on a boat waiting on the weather", async () => {
    const evening = await queuedForTomorrow("booking_confirmation");
    expect(await evening({ conditionsHold: true })).toEqual([1, null]);
  });
});

it.each(["package_gift", "weekly_digest"] as const)(
  "%s waits for the shop's morning, then goes",
  async (kind) => {
    const { db, shop } = ctx;
    vi.stubEnv("DIVEDAY_CLOCK", BOOKED);
    const message = { ...sampleNotification(kind), shopId: shop.id, to: TO };
    await sendNotification(db, message, throttled());
    const working = fakeEmail();
    expect(await pass("2026-07-22T06:00:05.000Z", working.provider)).toMatchObject({ queued: 1 });
    expect(await pass("2026-07-22T07:00:00.000Z", working.provider)).toMatchObject({ scanned: 0 });
    expect(await pass("2026-07-22T09:00:05.000Z", working.provider)).toMatchObject({ queued: 1 });
    expect(working.sent).toHaveLength(0);
    expect(await pass("2026-07-22T12:00:05.000Z", working.provider)).toMatchObject({ sent: 1 });
    expect(working.sent).toHaveLength(1);
  },
);

it("gives a message with no seat a deadline, so one hung send cannot hold up the tick", async () => {
  const { db, shop } = ctx;
  vi.stubEnv("DIVEDAY_CLOCK", BOOKED);
  const message = { ...sampleNotification("welcome"), shopId: shop.id, to: TO };
  await sendNotification(db, message, throttled());
  const deadlines: boolean[] = [];
  await pass(new Date(Date.parse(SAME_EVENING) + MINUTE_MS).toISOString(), {
    async send(_message, options) {
      deadlines.push(Boolean(options?.signal));
      return { status: "sent", providerMessageId: "m" };
    },
  });
  expect(deadlines).toEqual([true]);
});
