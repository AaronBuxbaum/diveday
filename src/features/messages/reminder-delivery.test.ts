import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { notificationDeliveries, peopleWithRemoved } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { recordingSes } from "@/test/ses-fake";
import { sendDueReminders } from "./reminders";
import { PHONE } from "./reminders.test-support";

const EMAIL = "delivery@simulator.amazonses.com";
const ctx = fileScopedShopContext();

async function dueReminder(reach: { email: string | null } = { email: EMAIL }) {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    { actor: "staff", shopId: shop.id, tripId: reef.id, fullName: "Wynn Held", email: EMAIL },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0].bookingId;
  await db
    .update(peopleWithRemoved)
    .set({ phone: PHONE, email: reach.email })
    .where(eq(peopleWithRemoved.email, EMAIL));
  const ses = recordingSes();
  const sms = fakeSms();
  const now = new Date(reef.startsAt.getTime() - 100 * 60 * 60 * 1000);
  return {
    db,
    ses,
    texts: () => sms.sent.filter((message) => message.to === PHONE),
    pass: () =>
      sendDueReminders(db, {
        now,
        emailProvider: ses.provider,
        smsProvider: sms.provider,
        appOrigin: null,
      }),
    rows: () =>
      db
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.bookingId, bookingId)),
  };
}

describe("a reminder email the demo shop's hold kept back", () => {
  it("is not read as a dead address: no text stands in for it", async () => {
    const reminder = await dueReminder();
    await reminder.pass();
    expect(reminder.ses.sent).toHaveLength(0);
    expect(reminder.texts()).toHaveLength(0);
    expect(await reminder.rows()).toEqual([
      expect.objectContaining({
        kind: "trip_reminder_7d",
        channel: "email",
        status: "failed",
        sendErrorCode: "demo_shop_held",
        sendHttpStatus: null,
        sendError: null,
      }),
    ]);
  });

  it("is settled: the next hourly pass leaves the row alone", async () => {
    const reminder = await dueReminder();
    const first = await reminder.pass();
    const [held] = await reminder.rows();
    advanceClock();
    const second = await reminder.pass();
    expect(await reminder.rows()).toEqual([held]);
    expect(first.failed).toBeGreaterThan(0);
    expect(second.failed).toBe(0);
  });

  it("still emails, then texts, at a real shop", async () => {
    const reminder = await dueReminder();
    await reminder.db.execute(sql`update shops set is_demo = false where slug = 'blue-mantis'`);
    await reminder.pass();
    expect(reminder.ses.sent.length).toBeGreaterThan(0);
    expect(reminder.texts()).toHaveLength(1);
  });
});

describe("a reminder text the demo shop's hold kept back", () => {
  it("is recorded as held and settled, for a diver with only a phone", async () => {
    const reminder = await dueReminder({ email: null });
    await reminder.pass();
    const rows = await reminder.rows();
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "trip_reminder_7d",
        channel: "sms",
        status: "failed",
        sendErrorCode: "demo_shop_held",
      }),
    ]);
    advanceClock();
    await reminder.pass();
    expect(await reminder.rows()).toEqual(rows);
    expect(reminder.texts()).toEqual([]);
  });
});
