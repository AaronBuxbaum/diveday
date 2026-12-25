import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { peopleWithRemoved, shops } from "@/db/schema";
import { editTripConditions } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms, fakeCourtesy as fakeWhatsApp } from "@/test/fakes";
import { sendDueReminders } from "./reminders";

// The night-before brief in full travels over WhatsApp; the SMS is its short form.
const PHONE = "+13055559997";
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
      fullName: "Wren WhatsApp",
      email: "reminders-wren@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0].bookingId;
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.email, "reminders-wren@example.com"));
  const inWeekBucket = new Date(reef.startsAt.getTime() - 100 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, personId: person.id, inWeekBucket };
}

const emailsFor = (email: ReturnType<typeof fakeEmail>, bookingId: string) =>
  email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId);

describe("the night-before brief on WhatsApp", () => {
  it("puts the night-before conditions and contact on WhatsApp, not the SMS or the email", async () => {
    const { db, shop, reef, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    await editTripConditions(db, shop.id, reef.id, {
      conditionsSummary: "Warm and glassy — a perfect first-dive day",
      waterTemperatureC: 27,
      visibilityMeters: 20,
      surfaceConditions: "calm",
    });
    // Celsius and metres here, so this case and the next read the same stored
    // row in the two systems; the Key Largo demo itself starts on Fahrenheit.
    await db
      .update(shops)
      .set({ temperatureUnit: "celsius", depthUnit: "meters" })
      .where(eq(shops.id, shop.id));
    await db.update(shops).set({ contactPhone: "+13055551234" }).where(eq(shops.id, shop.id));
    const email = fakeEmail();
    const sms = fakeSms();
    const whatsapp = fakeWhatsApp();
    // 6h out lands in the 24-hour bucket, inside the send window.
    const dayNow = new Date(reef.startsAt.getTime() - 6 * 60 * 60 * 1000);
    expect(dayNow.getTime()).toBeGreaterThan(inWeekBucket.getTime());

    await sendDueReminders(db, {
      now: dayNow,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      whatsAppProviders: new Map([[shop.id, whatsapp.provider]]),
      appOrigin: null,
    });

    const [reminder] = emailsFor(email, bookingId);
    expect(reminder.kind).toBe("trip_reminder_24h");
    expect("brief" in reminder).toBe(false);
    const [message] = whatsapp.sent.filter((m) => m.to === PHONE);
    expect(message.body).toContain("Warm and glassy");
    expect(message.body).toContain("27°C");
    expect(message.body).toContain("+13055551234");
  });

  it("writes the WhatsApp conditions in the shop's own units", async () => {
    // Same stored row as the test above (Celsius and metres on disk); only the
    // shop's two display settings differ, and the text must follow them or it
    // will disagree with the trip page it links to.
    const { db, shop, reef, personId } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    await editTripConditions(db, shop.id, reef.id, {
      waterTemperatureC: 27,
      visibilityMeters: 20,
    });
    await db
      .update(shops)
      .set({ temperatureUnit: "fahrenheit", depthUnit: "feet" })
      .where(eq(shops.id, shop.id));
    const whatsapp = fakeWhatsApp();

    await sendDueReminders(db, {
      now: new Date(reef.startsAt.getTime() - 6 * 60 * 60 * 1000),
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      whatsAppProviders: new Map([[shop.id, whatsapp.provider]]),
      appOrigin: null,
    });

    const [message] = whatsapp.sent.filter((m) => m.to === PHONE);
    expect(message.body).toContain("81°F");
    expect(message.body).toContain("66 ft");
    expect(message.body).not.toContain("27°C");
  });
});
