// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { claimHeldSend, executeHeldSend, holdSend } from "@/db/messages/held-sends";
import {
  activityEventsAllAudiences,
  departureNotes,
  peopleWithRemoved,
  shops,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_NOTES_PER_DEPARTURE } from "@/lib/trips/departure-notes";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import {
  checkDepartureNote,
  departureNoteAudience,
  listDepartureNotes,
  sendDepartureNote,
} from "./departure-notes";
import { createTrip, setTripStatus } from "./trips";

/**
 * **A note to everyone on a departure** (batch 4, J4). The message reaches
 * every diver on the boat, so what may be said, and to which departure, is
 * checked at the hold and again at the send.
 */
const ctx = fileScopedShopContext();
const HOUR = 3_600_000;
const NOTE = "Marina lot closed, park at the Elks lodge.";

async function departure(
  db: AppDb,
  shopId: string,
  startsAt = new Date(nowDate().getTime() + 6 * HOUR),
) {
  const trip = await createTrip(db, {
    shopId,
    title: "Note test",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR),
    capacity: 8,
  });
  if (!trip) throw new Error("trip not created");
  return trip;
}

let seq = 0;
async function book(
  db: AppDb,
  shopId: string,
  tripId: string,
  contact: { email?: string; phone?: string },
) {
  seq += 1;
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName: `Note Diver ${seq}`,
    email: contact.email,
    phone: contact.phone,
  });
  if (!outcome.ok) throw new Error(`seat refused: ${outcome.reason}`);
  return outcome;
}

async function actor(db: AppDb, shopId: string) {
  const [row] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName: "Desk Staffer" })
    .returning({ id: peopleWithRemoved.id });
  if (!row) throw new Error("actor not inserted");
  return row.id;
}

describe("sendDepartureNote", () => {
  it("sends once to every held seat by its usual channel, and records it", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-a@example.com" });
    await book(db, shop.id, trip.id, { phone: "+13055550111" });
    const gone = await book(db, shop.id, trip.id, { email: "note-gone@example.com" });
    await cancelBooking(db, shop.id, gone.bookingId);
    const staffer = await actor(db, shop.id);
    const email = fakeEmail();
    const sms = fakeSms();

    const outcome = await sendDepartureNote(
      db,
      { shopId: shop.id, tripId: trip.id, body: `  ${NOTE}\n`, actorPersonId: staffer },
      { emailProvider: email.provider, smsProvider: sms.provider, whatsAppProviders: new Map() },
    );

    expect(outcome).toMatchObject({ ok: true, recipients: 2, delivered: 2 });
    expect(email.sent.map((n) => n.to)).toEqual(["note-a@example.com"]);
    expect(email.sent[0]).toMatchObject({ kind: "departure_note", body: NOTE });
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]?.body).toContain(NOTE);

    const notes = await listDepartureNotes(db, shop.id, trip.id);
    expect(notes).toEqual([
      expect.objectContaining({
        body: NOTE,
        recipients: 2,
        delivered: 2,
        sentByName: "Desk Staffer",
      }),
    ]);
    const lines = await db
      .select({ code: activityEventsAllAudiences.code })
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.tripId, trip.id),
          eq(activityEventsAllAudiences.code, "departure_note_sent"),
        ),
      );
    expect(lines).toHaveLength(1);
  });

  it("sends and records a note with a link that runs to 500 characters", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-link@example.com" });
    const email = fakeEmail();
    const body = `Park here: https://maps.app.goo.gl/abc123 ${"x".repeat(500)}`.slice(0, 500);

    const outcome = await sendDepartureNote(
      db,
      { shopId: shop.id, tripId: trip.id, body, actorPersonId: null },
      { emailProvider: email.provider },
    );
    expect(outcome).toMatchObject({ ok: true, recipients: 1, delivered: 1 });
    expect(email.sent[0]).toMatchObject({ kind: "departure_note", body });
    expect(await listDepartureNotes(db, shop.id, trip.id)).toEqual([
      expect.objectContaining({ body }),
    ]);
  });

  it("refuses a note over 500 characters and sends nothing", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-long@example.com" });
    const email = fakeEmail();
    const outcome = await sendDepartureNote(
      db,
      { shopId: shop.id, tripId: trip.id, body: "x".repeat(501), actorPersonId: null },
      { emailProvider: email.provider },
    );
    expect(outcome).toEqual({ ok: false, reason: "too_long" });
    expect(email.sent).toEqual([]);
  });

  it("refuses a cancelled departure", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await setTripStatus(db, shop.id, trip.id, "cancelled");
    expect(await checkDepartureNote(db, { shopId: shop.id, tripId: trip.id, body: NOTE })).toEqual({
      ok: false,
      reason: "cancelled",
    });
  });

  it("refuses a rehearsal: nothing about one is sent", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await db
      .update(tripsWithDeleted)
      .set({ isRehearsal: true, isPrivate: true })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await checkDepartureNote(db, { shopId: shop.id, tripId: trip.id, body: NOTE })).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("refuses a departure that has sailed", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, new Date(nowDate().getTime() - 3 * HOUR));
    expect(await checkDepartureNote(db, { shopId: shop.id, tripId: trip.id, body: NOTE })).toEqual({
      ok: false,
      reason: "past",
    });
  });

  it("takes a note on a multi-day course after day one sails, until its last day does (#2393)", async () => {
    const { db, shop } = ctx;
    const dayOne = new Date(nowDate().getTime() - 27 * HOUR);
    const course = await createTrip(db, {
      shopId: shop.id,
      title: "Three-day course",
      startsAt: dayOne,
      endsAt: new Date(dayOne.getTime() + 52 * HOUR),
      capacity: 8,
      scheduleDays: [0, 1, 2].map((day) => ({
        dayNumber: day + 1,
        startsAt: new Date(dayOne.getTime() + day * 24 * HOUR),
        endsAt: new Date(dayOne.getTime() + day * 24 * HOUR + 4 * HOUR),
      })),
    });
    if (!course) throw new Error("course not created");
    expect(
      await checkDepartureNote(db, { shopId: shop.id, tripId: course.id, body: NOTE }),
    ).toMatchObject({ ok: true });
    expect(
      await checkDepartureNote(db, {
        shopId: shop.id,
        tripId: course.id,
        body: NOTE,
        now: new Date(dayOne.getTime() + 51 * HOUR),
      }),
    ).toEqual({ ok: false, reason: "past" });
  });

  it("dates a note sent between a course's days by the day still to come, not day one", async () => {
    const { db, shop } = ctx;
    // Booked while it was ahead; then day one sails 30 hours ago and day
    // two finishes two hours ago.
    const days = (dayOne: Date) =>
      [0, 1, 2].map((day) => ({
        dayNumber: day + 1,
        startsAt: new Date(dayOne.getTime() + day * 24 * HOUR),
        endsAt: new Date(dayOne.getTime() + day * 24 * HOUR + 4 * HOUR),
      }));
    const ahead = new Date(nowDate().getTime() + 6 * HOUR);
    const course = await createTrip(db, {
      shopId: shop.id,
      title: "Three-day course",
      startsAt: ahead,
      endsAt: new Date(ahead.getTime() + 52 * HOUR),
      capacity: 8,
      scheduleDays: days(ahead),
    });
    if (!course) throw new Error("course not created");
    await book(db, shop.id, course.id, { email: "note-day-three@example.com" });
    const dayOne = new Date(nowDate().getTime() - 30 * HOUR);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: dayOne, endsAt: new Date(dayOne.getTime() + 52 * HOUR) })
      .where(eq(tripsWithDeleted.id, course.id));
    for (const day of days(dayOne)) {
      await db
        .update(tripScheduleDays)
        .set({ startsAt: day.startsAt, endsAt: day.endsAt })
        .where(
          and(
            eq(tripScheduleDays.tripId, course.id),
            eq(tripScheduleDays.dayNumber, day.dayNumber),
          ),
        );
    }
    const email = fakeEmail();
    const sent = await sendDepartureNote(
      db,
      { shopId: shop.id, tripId: course.id, body: NOTE, actorPersonId: null },
      { emailProvider: email.provider },
    );
    expect(sent).toMatchObject({ ok: true });
    expect(email.sent[0]).toMatchObject({
      kind: "departure_note",
      startsAt: new Date(dayOne.getTime() + 48 * HOUR),
    });
  });

  it("refuses past the per-departure cap", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-cap@example.com" });
    const email = fakeEmail();
    for (let i = 0; i < DEPARTURE_NOTES_PER_DEPARTURE; i += 1) {
      const sent = await sendDepartureNote(
        db,
        { shopId: shop.id, tripId: trip.id, body: `${NOTE} ${i}`, actorPersonId: null },
        { emailProvider: email.provider },
      );
      expect(sent.ok).toBe(true);
    }
    const over = await sendDepartureNote(
      db,
      { shopId: shop.id, tripId: trip.id, body: NOTE, actorPersonId: null },
      { emailProvider: email.provider },
    );
    expect(over).toEqual({ ok: false, reason: "limit" });
    expect(email.sent).toHaveLength(DEPARTURE_NOTES_PER_DEPARTURE);
  });

  it("holds the cap when sends race: exactly the cap is written and sent", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-race-a@example.com" });
    await book(db, shop.id, trip.id, { email: "note-race-b@example.com" });
    const email = fakeEmail();

    const outcomes = await Promise.all(
      Array.from({ length: DEPARTURE_NOTES_PER_DEPARTURE + 2 }, (_, i) =>
        sendDepartureNote(
          db,
          { shopId: shop.id, tripId: trip.id, body: `${NOTE} ${i}`, actorPersonId: null },
          { emailProvider: email.provider },
        ),
      ),
    );

    expect(outcomes.filter((o) => o.ok)).toHaveLength(DEPARTURE_NOTES_PER_DEPARTURE);
    expect(outcomes.filter((o) => !o.ok)).toEqual([
      { ok: false, reason: "limit" },
      { ok: false, reason: "limit" },
    ]);
    const rows = await db.select().from(departureNotes).where(eq(departureNotes.tripId, trip.id));
    expect(rows).toHaveLength(DEPARTURE_NOTES_PER_DEPARTURE);
    expect(email.sent).toHaveLength(DEPARTURE_NOTES_PER_DEPARTURE * 2);
  });

  it("counts notes still held against the cap at the hold", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    for (let i = 0; i < DEPARTURE_NOTES_PER_DEPARTURE; i += 1) {
      await holdSend(db, {
        shopId: shop.id,
        payload: { kind: "departure_note", tripId: trip.id, body: `${NOTE} ${i}` },
        actorPersonId: null,
      });
    }
    expect(
      await checkDepartureNote(db, {
        shopId: shop.id,
        tripId: trip.id,
        body: NOTE,
        countHeld: true,
      }),
    ).toEqual({ ok: false, reason: "limit" });
    // The send itself counts only what was sent.
    expect(
      (await checkDepartureNote(db, { shopId: shop.id, tripId: trip.id, body: NOTE })).ok,
    ).toBe(true);
  });

  it("cannot reach another shop's departure", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-cross@example.com" });
    const [other] = await db
      .insert(shops)
      .values({
        name: "Coral Ledge Divers",
        slug: "coral-ledge-notes",
        timezone: "America/New_York",
      })
      .returning({ id: shops.id });
    if (!other) throw new Error("second shop not inserted");
    const email = fakeEmail();

    const outcome = await sendDepartureNote(
      db,
      { shopId: other.id, tripId: trip.id, body: NOTE, actorPersonId: null },
      { emailProvider: email.provider },
    );
    expect(outcome).toEqual({ ok: false, reason: "not_found" });
    expect(email.sent).toEqual([]);
    expect(await departureNoteAudience(db, other.id, trip.id)).toBe(0);
  });

  it("counts only held seats as the audience", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    expect(await departureNoteAudience(db, shop.id, trip.id)).toBe(0);
    await book(db, shop.id, trip.id, { email: "note-aud@example.com" });
    expect(await departureNoteAudience(db, shop.id, trip.id)).toBe(1);
  });
});

describe("a held departure note", () => {
  it("is refused at release when the departure was cancelled during the hold", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await book(db, shop.id, trip.id, { email: "note-held@example.com" });
    const held = await holdSend(db, {
      shopId: shop.id,
      payload: { kind: "departure_note", tripId: trip.id, body: NOTE },
      actorPersonId: null,
    });
    await setTripStatus(db, shop.id, trip.id, "cancelled");

    const claim = await claimHeldSend(db, shop.id, held.id, undefined, { early: true });
    if (claim.status !== "claimed") throw new Error(`not claimed: ${claim.status}`);
    expect(await executeHeldSend(db, claim.row)).toEqual({
      kind: "departure_note",
      outcome: { ok: false, reason: "cancelled" },
    });
    const rows = await db.select().from(departureNotes).where(eq(departureNotes.tripId, trip.id));
    expect(rows).toEqual([]);
  });

  it("will not hold a note past 500 characters", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id);
    await expect(
      holdSend(db, {
        shopId: shop.id,
        payload: { kind: "departure_note", tripId: trip.id, body: "x".repeat(501) },
        actorPersonId: null,
      }),
    ).rejects.toThrow();
  });
});
