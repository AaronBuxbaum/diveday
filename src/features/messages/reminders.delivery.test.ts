import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { drainNotificationRetries } from "@/db/messages/notifications";
import {
  bookings,
  notificationDeliveries,
  notificationSendQueue,
  peopleWithRemoved,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { sendDueReminders } from "./reminders";

// The seeded shop has bookings on other trips too; every assertion filters to
// this test's booking or phone.
const PHONE = "+13055559998";
const ctx = fileScopedShopContext({ realShop: true });

async function reminderContext() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Dee Delivery",
      email: "reminders-dee@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0].bookingId;
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.email, "reminders-dee@example.com"));
  // 100h out lands in the 7-day bucket (T-168h .. T-24h).
  const inWeekBucket = new Date(reef.startsAt.getTime() - 100 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, personId: person.id, inWeekBucket };
}

const rowsFor = (db: Awaited<ReturnType<typeof reminderContext>>["db"], bookingId: string) =>
  db.select().from(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));

const emailsFor = (email: ReturnType<typeof fakeEmail>, bookingId: string) =>
  email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId);

describe("a reminder's channel (notifications-03, -10)", () => {
  it("lets a fresh confirmation stand in for the week-out nudge, writing nothing (notifications-10)", async () => {
    const { db, bookingId, inWeekBucket } = await reminderContext();
    await db
      .update(bookings)
      .set({ createdAt: new Date(inWeekBucket.getTime() - 60 * 60 * 1000) })
      .where(eq(bookings.id, bookingId));
    const email = fakeEmail();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("texts the reminder instead when the diver's email address is dead (notifications-03)", async () => {
    const { db, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const bounced = fakeEmail({
      status: "failed",
      retryable: false,
      errorCode: "recipient_suppressed",
    });
    const sms = fakeSms({ status: "sent", providerMessageId: "SM_fallback" });
    const pass = () =>
      sendDueReminders(db, {
        now: inWeekBucket,
        emailProvider: bounced.provider,
        smsProvider: sms.provider,
        appOrigin: null,
      });
    const summary = await pass();
    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(1);
    expect(summary.failed).toBe(0);
    // The text is the tracked channel now, so the next pass is a no-op.
    await pass();
    expect(emailsFor(bounced, bookingId)).toHaveLength(1);
    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(1);
    const rows = await rowsFor(db, bookingId);
    expect(rows.map((row) => row.status).sort()).toEqual(["failed", "sent"]);
  });

  it("does not text on a throttled email: the next pass retries the email", async () => {
    const { db, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" })
        .provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(0);
  });
});

/**
 * notifications-02: the hourly pass is a reminder's retry. A throttled send
 * used to be queued as well, so the next pass sent it and the daily drain sent
 * it again, after the boat had left and at 02:00 in the far east.
 */
describe("a reminder that failed once", () => {
  it("is retried by the next pass and never queued for the daily drain", async () => {
    const { db, shop, bookingId, inWeekBucket } = await reminderContext();
    const pass = (emailProvider: ReturnType<typeof fakeEmail>["provider"]) =>
      sendDueReminders(db, {
        now: inWeekBucket,
        emailProvider,
        smsProvider: fakeSms().provider,
        appOrigin: null,
      });
    const throttled = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
    await pass(throttled.provider);
    expect(emailsFor(throttled, bookingId)).toHaveLength(1);
    const accepted = fakeEmail();
    await pass(accepted.provider);
    expect(emailsFor(accepted, bookingId)).toHaveLength(1);

    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));
    const drained = fakeEmail();
    await drainNotificationRetries(db, { provider: drained.provider, now: inWeekBucket });
    expect(emailsFor(drained, bookingId)).toHaveLength(0);
  });
});
