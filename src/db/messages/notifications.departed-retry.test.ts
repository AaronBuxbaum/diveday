import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { notificationSendQueue, peopleWithRemoved } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { Notification } from "@/lib/messages/notifications";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { drainNotificationRetries, sendNotification } from "./notifications";

const ctx = fileScopedShopContext();

async function queuedWaiverLink() {
  const { db, shop } = ctx;
  const reef = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((t) =>
    t.title.startsWith("Two-Tank Reef — Molasses"),
  );
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Dana Departed",
      email: "departed-retry@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.email, "departed-retry@example.com"));
  if (!person) throw new Error("booked person missing");
  const notification: Notification = {
    kind: "waiver_request",
    waiverRecordId: crypto.randomUUID(),
    bookingId: party.bookings[0].bookingId,
    shopId: shop.id,
    to: "departed-retry@example.com",
    locale: "en-US",
    diverName: "Dana Departed",
    shopName: shop.name,
    completionUrl: "https://dive.day/w/abc",
    expiresAt: new Date(reef.startsAt.getTime() + 24 * HOUR_MS),
    timezone: shop.timezone,
  };
  const throttled = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
  await sendNotification(db, notification, throttled.provider);
  await db
    .update(notificationSendQueue)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(notificationSendQueue.shopId, shop.id));
  return { db, reef };
}

const mine = (email: ReturnType<typeof fakeEmail>) =>
  email.sent.filter((n) => "to" in n && n.to === "departed-retry@example.com");

describe("the retry drain and a departure that has sailed (notifications-02)", () => {
  it("drops a queued run-up message once the boat has left", async () => {
    const { db, reef } = await queuedWaiverLink();
    const drained = fakeEmail();
    await drainNotificationRetries(db, {
      provider: drained.provider,
      now: new Date(reef.startsAt.getTime() + 3 * HOUR_MS),
    });
    expect(mine(drained)).toHaveLength(0);
    const [row] = await db
      .select({ status: notificationSendQueue.status, errorCode: notificationSendQueue.errorCode })
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, ctx.shop.id));
    expect(row).toMatchObject({ status: "failed", errorCode: "departed" });
  });

  it("still sends it before the departure", async () => {
    const { db, reef } = await queuedWaiverLink();
    const drained = fakeEmail();
    await drainNotificationRetries(db, {
      provider: drained.provider,
      now: new Date(reef.startsAt.getTime() - 3 * HOUR_MS),
    });
    expect(mine(drained)).toHaveLength(1);
  });

  it("parks a queued message the demo shop's hold keeps back, under the hold's own code", async () => {
    const { db, reef } = await queuedWaiverLink();
    const held = fakeEmail({ status: "withheld", reason: "demo_shop" });
    const drain = () =>
      drainNotificationRetries(db, {
        provider: held.provider,
        now: new Date(reef.startsAt.getTime() - 3 * HOUR_MS),
      });
    await drain();
    await drain();
    expect(mine(held)).toHaveLength(1);
    const [row] = await db
      .select({ status: notificationSendQueue.status, errorCode: notificationSendQueue.errorCode })
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, ctx.shop.id));
    expect(row).toEqual({ status: "failed", errorCode: "demo_shop_held" });
  });
});
