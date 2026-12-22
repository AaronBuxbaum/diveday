import { and, eq, inArray } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { bookings, notificationDeliveries, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { sendDueReminders } from "@/features/messages/reminders";
import { DAY_MS, HOUR_MS, nowDate } from "@/lib/time/clock";
import { wallTimeToUtc } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { handleSmsKeyword } from "./keyword-reply";

const ctx = fileScopedShopContext();
const PHONE = "+13055550909";

afterEach(() => vi.unstubAllEnvs());

it("does not guess between a weekend's two boats reminded by the same reminder run", async () => {
  const { db, shop } = ctx;
  const ids: string[] = [];
  const day = new Date(nowDate().getTime() + 2 * DAY_MS);
  const run = wallTimeToUtc(
    {
      year: day.getUTCFullYear(),
      month: day.getUTCMonth() + 1,
      day: day.getUTCDate(),
      hour: 12,
      minute: 0,
    },
    shop.timezone,
  );
  for (const [title, daysOut] of [
    ["Saturday Reef", 4],
    ["Sunday Wreck", 5],
  ] as const) {
    const startsAt = new Date(run.getTime() + daysOut * DAY_MS);
    const [trip] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
        capacity: 8,
      })
      .returning();
    if (!trip) throw new Error("trip missing");
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Wes Weekend",
        email: "wes-weekend@example.com",
      },
    ]);
    if (!party.ok) throw new Error(party.reason);
    ids.push(party.bookings[0].bookingId);
  }
  await db
    .update(peopleWithRemoved)
    .set({ phone: PHONE })
    .where(eq(peopleWithRemoved.email, "wes-weekend@example.com"));
  await db
    .update(bookings)
    .set({ createdAt: new Date(run.getTime() - 3 * DAY_MS) })
    .where(inArray(bookings.id, ids));
  let clock = run.getTime();
  const tick = () => {
    clock += 400;
    vi.stubEnv("DIVEDAY_CLOCK", new Date(clock).toISOString());
  };
  tick();
  await sendDueReminders(db, {
    now: run,
    emailProvider: fakeEmail().provider,
    smsProvider: fakeSms(undefined, {
      send: async () => {
        tick();
        return { status: "sent", providerMessageId: `sms-${clock}` };
      },
    }).provider,
    appOrigin: "https://diveday.example",
  });
  const texted = await db
    .select({ id: notificationDeliveries.id, at: notificationDeliveries.attemptedAt })
    .from(notificationDeliveries)
    .where(
      and(
        inArray(notificationDeliveries.bookingId, ids),
        eq(notificationDeliveries.channel, "sms"),
        eq(notificationDeliveries.status, "sent"),
      ),
    );
  expect(texted).toHaveLength(2);
  const gap = Math.abs((texted[0]?.at.getTime() ?? 0) - (texted[1]?.at.getTime() ?? 0));
  expect(gap).toBeLessThan(60_000);

  const now = new Date(run.getTime() + HOUR_MS);
  expect(
    await handleSmsKeyword(
      db,
      { phone: PHONE, body: "C", receivedAt: now, providerMessageId: "sns-same-pass" },
      { now, sms: fakeSms().provider },
    ),
  ).toBe("ambiguous");
});
