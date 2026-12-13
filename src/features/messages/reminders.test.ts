import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import {
  bookingCapabilities,
  bookings,
  notificationDeliveries,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { setShopDockDayRhythm } from "@/db/shop-setup/shops";
import { editTrip, moveTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { DEFAULT_DOCK_DAY_RHYTHM } from "@/lib/sites/diver-planning";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { fakeEmail, fakeSms, fakeCourtesy as fakeWhatsApp } from "@/test/fakes";
import { sendDueReminders } from "./reminders";
import { emailsFor, PHONE } from "./reminders.test-support";

const ORIGIN = "https://diveday.example";

/**
 * The file's shared database unless a test hands it another. The two tests
 * that compare against a control run need the control in a database of its
 * own — a pass writes delivery rows, and the measured pass would read them.
 */
async function reminderContext(source: Awaited<ReturnType<typeof seededShopContext>> = ctx) {
  const { db, shop } = source;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Pat Party",
      email: "reminders-pat@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0].bookingId;
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.email, "reminders-pat@example.com"));
  // 100h out lands in the 7-day bucket (T-168h .. T-24h).
  const inWeekBucket = new Date(reef.startsAt.getTime() - 100 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, personId: person.id, inWeekBucket };
}

function rowsFor(db: Awaited<ReturnType<typeof reminderContext>>["db"], bookingId: string) {
  return db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.bookingId, bookingId));
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("sendDueReminders", () => {
  it("emails the due 7-day reminder, records it, and is a no-op on a second run", async () => {
    const { db, bookingId, inWeekBucket } = await reminderContext();
    const email = fakeEmail();
    const sms = fakeSms();
    const opts = {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: null,
    };

    await sendDueReminders(db, opts);
    expect(emailsFor(email, bookingId)).toHaveLength(1);
    expect(emailsFor(email, bookingId)[0].kind).toBe("trip_reminder_7d");
    const rows = await rowsFor(db, bookingId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "trip_reminder_7d", status: "sent" });

    // Dedup: the delivery row already exists, so this booking never re-sends.
    await sendDueReminders(db, opts);
    expect(emailsFor(email, bookingId)).toHaveLength(1);
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });

  it("holds a held seat's reminder until staff confirm who it is", async () => {
    // The reminder carries the readiness link, and it goes to the
    // matched person's address — who may not be the human who took the seat.
    const { db, bookingId, inWeekBucket } = await reminderContext();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: inWeekBucket })
      .where(eq(bookings.id, bookingId));
    const email = fakeEmail();
    const opts = {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    };
    const held = await sendDueReminders(db, opts);
    expect(held.identityHeld).toBeGreaterThan(0);
    expect(emailsFor(email, bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, bookingId));
    await sendDueReminders(db, opts);
    expect(emailsFor(email, bookingId)).toHaveLength(1);
  });

  it("sends nothing for a booking before any cadence opens", async () => {
    const { db, bookingId, reef } = await reminderContext();
    const email = fakeEmail();
    await sendDueReminders(db, {
      now: new Date(reef.startsAt.getTime() - 300 * 60 * 60 * 1000),
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("adds a courtesy SMS when the diver has a textable phone and email sent", async () => {
    const { db, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    const mine = sms.sent.filter((m) => m.to === PHONE);
    expect(mine).toHaveLength(1);
  });

  it("texts where to meet and the diver's own trip-prep link (ux review 2026-10-11, items 4 and 6)", async () => {
    const { db, reef, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    await db
      .update(tripsWithDeleted)
      .set({
        meetingPointLabel: "North Pier",
        meetingPointAddress: "1 Dock St",
        arrivalLandmark: "Blue awning",
      })
      .where(eq(tripsWithDeleted.id, reef.id));
    const sms = fakeSms();
    const email = fakeEmail();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: ORIGIN,
    });
    const [text] = sms.sent.filter((m) => m.to === PHONE);
    expect(text.body).toContain("Meet at North Pier, 1 Dock St.");
    // The short form: the landmark is the email's, not the text's.
    expect(text.body).not.toContain("Blue awning");
    expect(text.body).toMatch(/Your trip prep: https:\/\/diveday\.example\/ready\//);
    const [mail] = emailsFor(email, bookingId);
    if (mail.kind !== "trip_reminder_7d") throw new Error(`unexpected ${mail.kind}`);
    // The email is a sentence and the thread link: where to meet
    // is on the thread, so no meeting point travels with it.
    expect("meetingPoint" in mail).toBe(false);
    // One capability, the same link on both channels.
    expect(text.body).toContain(mail.readinessUrl);
  });

  it("sends the courtesy text over the shop's WhatsApp when it has connected one", async () => {
    const { db, shop, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    const whatsapp = fakeWhatsApp();

    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      whatsAppProviders: new Map([[shop.id, whatsapp.provider]]),
      appOrigin: null,
    });

    const viaWhatsApp = whatsapp.sent.filter((m) => m.to === PHONE);
    expect(viaWhatsApp).toHaveLength(1);
    // The shop name rides along because WhatsApp needs it as a template variable.
    expect(viaWhatsApp[0].shopName).toBeTruthy();
    // Never both — one courtesy message per diver, per reminder.
    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(0);
  });

  it("falls back to SMS when the shop's WhatsApp rejects the diver's number", async () => {
    const { db, shop, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    // 131026: the diver simply is not on WhatsApp — the common real-world case.
    const whatsapp = fakeWhatsApp({ status: "failed", retryable: false, errorCode: "131026" });

    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      whatsAppProviders: new Map([[shop.id, whatsapp.provider]]),
      appOrigin: null,
    });

    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(1);
  });

  it("tracks a phone-only diver from a WhatsApp send when that is the channel used", async () => {
    const { db, shop, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const whatsapp = fakeWhatsApp({ status: "sent", providerMessageId: "wamid.only" });

    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms({ status: "not_configured" }).provider,
      whatsAppProviders: new Map([[shop.id, whatsapp.provider]]),
      appOrigin: null,
    });

    const [row] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.bookingId, bookingId));
    expect(row.status).toBe("sent");
    expect(row.providerMessageId).toBe("wamid.only");
  });

  it("ends every text with how to stop them, in the diver's language", async () => {
    const { db, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE, locale: "es-ES" })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    const mine = sms.sent.filter((m) => m.to === PHONE);
    expect(mine[0].body).toMatch(/ Responde STOP para darte de baja\.$/);
  });

  it("never texts a phone-only diver who replied STOP, and records why", async () => {
    const { db, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: inWeekBucket });
    const sms = fakeSms();

    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    expect(sms.sent.filter((m) => m.to === PHONE)).toHaveLength(0);
    const rows = await rowsFor(db, bookingId);
    expect(rows[0]).toMatchObject({ status: "failed", sendErrorCode: "opted_out" });
  });

  it("tracks a phone-only diver from the SMS result, not email", async () => {
    const { db, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const email = fakeEmail();
    const sms = fakeSms({ status: "sent", providerMessageId: "SM_only" });

    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)).toHaveLength(0);
    const rows = await rowsFor(db, bookingId);
    expect(rows[0]).toMatchObject({ status: "sent", providerMessageId: "SM_only" });
  });

  it("carries only what its sentence and its link are made of into the reminder email", async () => {
    const { db, shop, bookingId, inWeekBucket } = await reminderContext();
    await setShopDockDayRhythm(db, shop.id, { ...DEFAULT_DOCK_DAY_RHYTHM, dockCallMinutes: 45 });
    const email = fakeEmail();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: null,
    });
    const [reminder] = emailsFor(email, bookingId);
    expect(reminder.kind).toBe("trip_reminder_7d");
    if (reminder.kind !== "trip_reminder_7d") return;
    // The dock call, the checklist and the review answer live on the thread; the
    // email holds a count of what is left and nothing it could drift from.
    for (const gone of [
      "brief",
      "diverName",
      "endsAt",
      "hotelPickupLocation",
      "learningMaterials",
      "meetingPoint",
      "outstanding",
      "pickupTime",
      "scheduleDays",
    ]) {
      expect(gone in reminder, gone).toBe(false);
    }
    expect(reminder.open).toBeGreaterThanOrEqual(0);
  });

  it("records not_configured for a booking with no reachable channel", async () => {
    const { db, bookingId, inWeekBucket } = await reminderContext();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail({ status: "not_configured" }).provider,
      smsProvider: fakeSms({ status: "not_configured" }).provider,
      appOrigin: null,
    });
    const rows = await rowsFor(db, bookingId);
    expect(rows[0].status).toBe("not_configured");
  });

  it("mints no trip-prep link for a diver with no email and no phone", async () => {
    // The link rides the email and the text; with neither, a live readiness
    // token would only count against the booking's cap (security review of
    // code review 2026-10-13b).
    const { db, bookingId, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: null })
      .where(eq(peopleWithRemoved.id, personId));
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      appOrigin: "https://dive.day",
    });
    expect((await rowsFor(db, bookingId))[0].status).toBe("not_configured");
    expect(
      await db
        .select()
        .from(bookingCapabilities)
        .where(eq(bookingCapabilities.bookingId, bookingId)),
    ).toEqual([]);
  });
});

/**
 * A reminder is deduped per booking and cadence, so a diver
 * reminded the night before the old date heard nothing the night before the
 * new one: the message that carries the meeting time.
 */
describe("a moved departure's reminders", () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** The minimum patch `editTrip` takes: everything as it stands. */
  const tripPatchOf = (trip: typeof tripsWithDeleted.$inferSelect) => ({
    title: trip.title,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    capacity: trip.capacity,
    plannedDives: trip.plannedDives,
  });

  it("sends the night-before reminder again for the new date", async () => {
    const { db, shop, reef, bookingId } = await reminderContext();
    const email = fakeEmail();
    const send = (now: Date) =>
      sendDueReminders(db, {
        now,
        emailProvider: email.provider,
        smsProvider: fakeSms().provider,
        whatsAppProviders: new Map(),
        appOrigin: null,
      });
    const nightBefore = new Date(reef.startsAt.getTime() - 20 * 60 * 60 * 1000);
    await send(nightBefore);
    expect(emailsFor(email, bookingId).map((n) => n.kind)).toEqual(["trip_reminder_24h"]);

    const moved = await moveTrip(
      db,
      shop.id,
      reef.id,
      new Date(reef.startsAt.getTime() + 2 * DAY),
      {
        now: nightBefore,
      },
    );
    expect(moved.ok).toBe(true);
    await send(new Date(nightBefore.getTime() + 2 * DAY));
    expect(emailsFor(email, bookingId).map((n) => n.kind)).toEqual([
      "trip_reminder_24h",
      "trip_reminder_24h",
    ]);
  });

  it("re-arms on a retime saved from the trip page too", async () => {
    const { db, shop, reef, bookingId } = await reminderContext();
    const email = fakeEmail();
    const send = (now: Date) =>
      sendDueReminders(db, {
        now,
        emailProvider: email.provider,
        smsProvider: fakeSms().provider,
        whatsAppProviders: new Map(),
        appOrigin: null,
      });
    const nightBefore = new Date(reef.startsAt.getTime() - 20 * 60 * 60 * 1000);
    await send(nightBefore);
    expect(await rowsFor(db, bookingId)).toHaveLength(1);

    const [trip] = await db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, reef.id));
    const outcome = await editTrip(db, shop.id, reef.id, {
      ...tripPatchOf(trip),
      startsAt: new Date(reef.startsAt.getTime() + 2 * DAY),
      endsAt: new Date(trip.endsAt.getTime() + 2 * DAY),
    });
    expect(outcome.ok).toBe(true);
    expect((await rowsFor(db, bookingId)).map((r) => !!r.supersededAt)).toEqual([true]);
  });

  it("keeps the reminder already sent when an edit leaves the time alone", async () => {
    const { db, shop, reef, bookingId } = await reminderContext();
    const nightBefore = new Date(reef.startsAt.getTime() - 20 * 60 * 60 * 1000);
    await sendDueReminders(db, {
      now: nightBefore,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      whatsAppProviders: new Map(),
      appOrigin: null,
    });
    const [trip] = await db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, reef.id));
    const outcome = await editTrip(db, shop.id, reef.id, {
      ...tripPatchOf(trip),
      title: "Renamed reef",
    });
    expect(outcome.ok).toBe(true);
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });
});

describe("sendDueReminders locale (docs ADR 20260731-per-person-notification-locale)", () => {
  it("uses the shop's locale when the diver has never told us what they read", async () => {
    const { db, shop, bookingId, personId, inWeekBucket } = await reminderContext();
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE, locale: null })
      .where(eq(peopleWithRemoved.id, personId));
    const email = fakeEmail();
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)[0]).toMatchObject({ locale: "es-ES" });
  });

  it("prefers the diver's own recorded language over the shop's default", async () => {
    // Ingrid at a Cozumel shop: the shop speaks Spanish, she does not, and a
    // booking she made herself recorded that. The reminder follows her, not
    // the shop.
    const { db, shop, bookingId, personId, inWeekBucket } = await reminderContext();
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE, locale: "en-US" })
      .where(eq(peopleWithRemoved.id, personId));
    const email = fakeEmail();
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)[0]).toMatchObject({ locale: "en-US" });
  });

  it("teaches LATE on the night-before text, and only there (J3)", async () => {
    const { db, reef, personId, inWeekBucket } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    const week = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: week.provider,
      appOrigin: null,
    });
    expect(week.sent.find((m) => m.to === PHONE)?.body).not.toContain("Reply LATE");

    const day = fakeSms();
    await sendDueReminders(db, {
      now: new Date(reef.startsAt.getTime() - 6 * 60 * 60 * 1000),
      emailProvider: fakeEmail().provider,
      smsProvider: day.provider,
      appOrigin: null,
    });
    expect(day.sent.find((m) => m.to === PHONE)?.body).toContain("Running late? Reply LATE.");
  });

  it("teaches LATE only when the day is a boat, by dive mode (J3)", async () => {
    const { db, reef, personId } = await reminderContext();
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: PHONE })
      .where(eq(peopleWithRemoved.id, personId));
    await db
      .update(tripsWithDeleted)
      .set({ diveMode: "shore" })
      .where(eq(tripsWithDeleted.id, reef.id));
    const day = fakeSms();
    await sendDueReminders(db, {
      now: new Date(reef.startsAt.getTime() - 6 * 60 * 60 * 1000),
      emailProvider: fakeEmail().provider,
      smsProvider: day.provider,
      appOrigin: null,
    });
    const body = day.sent.find((m) => m.to === PHONE)?.body;
    expect(body).toBeDefined();
    expect(body).not.toContain("Reply LATE");
  });

  it("keeps both channels in one language — the SMS never diverges from the email", async () => {
    const { db, shop, personId, inWeekBucket } = await reminderContext();
    await db.update(shops).set({ defaultLocale: "en-US" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ phone: PHONE, locale: "es-ES" })
      .where(eq(peopleWithRemoved.id, personId));
    const sms = fakeSms();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      appOrigin: null,
    });
    const mine = sms.sent.filter((m) => m.to === PHONE);
    expect(mine).toHaveLength(1);
    // Spanish body, from an English shop, because Spanish is what she reads.
    expect(mine[0].body).toContain("Preséntate en el muelle");
    expect(mine[0].body).not.toContain("Please be at the dock");
  });

  it("ignores a stored value DiveDay carries no bundle for", async () => {
    const { db, shop, bookingId, personId, inWeekBucket } = await reminderContext();
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ locale: "de-DE" })
      .where(eq(peopleWithRemoved.id, personId));
    const email = fakeEmail();
    await sendDueReminders(db, {
      now: inWeekBucket,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: null,
    });
    expect(emailsFor(email, bookingId)[0]).toMatchObject({ locale: "es-ES" });
  });
});

/**
 * **A fixed 14:00 UTC batch cannot serve more than one longitude.**
 *
 * It is 10am in Florida, 22:00 in Singapore, midnight in Sydney and 03:00 in
 * Fiji — so a shop in the picker's own Asia-Pacific group texted every diver
 * sailing tomorrow in the middle of the night, every day.
 *
 * Held, not dropped, and safely so: a cadence bucket is hours wide — the
 * 24-hour reminder is due from T-24h right up to departure — and any 24-hour
 * span contains a whole daytime window, so skipping the quiet passes cannot
 * close the bucket.
 */
describe("reminders against the shop's civil hours", () => {
  const quietHoursContext = reminderContext;

  /** The same instant in the run-up, moved to a given shop-local hour. */
  function atLocalHour(reference: Date, hour: number) {
    const local = new Date(reference);
    // The seeded shop is America/New_York; in July that is UTC-4.
    local.setUTCHours(hour + 4, 0, 0, 0);
    return local;
  }

  it("holds a reminder that comes due at two in the morning", async () => {
    const { db, bookingId, inWeekBucket } = await quietHoursContext();

    const summary = await sendDueReminders(db, {
      now: atLocalHour(inWeekBucket, 2),
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      whatsAppProviders: new Map(),
      appOrigin: "https://dive.day",
    });

    expect(summary.held).toBeGreaterThan(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("sends it that morning instead, exactly once", async () => {
    const { db, bookingId, inWeekBucket } = await quietHoursContext();
    const email = fakeEmail();
    const send = (now: Date) =>
      sendDueReminders(db, {
        now,
        emailProvider: email.provider,
        smsProvider: fakeSms().provider,
        whatsAppProviders: new Map(),
        appOrigin: "https://dive.day",
      });

    // Three quiet passes, then the first one after the window opens. The
    // hourly cadence is what makes this the real sequence rather than a
    // contrivance.
    await send(atLocalHour(inWeekBucket, 2));
    await send(atLocalHour(inWeekBucket, 3));
    await send(atLocalHour(inWeekBucket, 7));
    expect(await rowsFor(db, bookingId)).toHaveLength(0);

    const morning = await send(atLocalHour(inWeekBucket, 9));

    expect(morning.held).toBe(0);
    // One row, not four: the held passes must not have queued anything.
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });
});
