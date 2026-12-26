import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import {
  bookings,
  inboundMessages,
  notificationDeliveries,
  peopleWithRemoved,
  staffReplies,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { DAY_MS, HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertTrip } from "@/test/rows";
import { handleSmsKeyword } from "./keyword-reply";

const ctx = fileScopedShopContext({ realShop: true });
const PHONE = "+13055550707";
const STRANGER = "+13055550808";

async function seatWithPhone() {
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
      fullName: "Tess Text",
      email: "tess-text@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  await db
    .update(peopleWithRemoved)
    .set({ phone: PHONE })
    .where(eq(peopleWithRemoved.email, "tess-text@example.com"));
  const now = new Date(reef.startsAt.getTime() - 2 * DAY_MS);
  return { db, shop, reef, bookingId: party.bookings[0].bookingId, now };
}

async function statusOf(bookingId: string) {
  const [row] = await ctx.db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return row?.status;
}

let sequence = 0;
function text(phone: string, body: string, receivedAt: Date) {
  sequence += 1;
  return { phone, body, receivedAt, providerMessageId: `sns-keyword-${sequence}` };
}

const CODE = /\b[2-9A-HJKMNP-Z]{6}\b/;

describe("handleSmsKeyword: C, M and the code by text, as on WhatsApp", () => {
  it("answers a C with the departure and a code, and releases nothing yet", async () => {
    const { db, shop, reef, bookingId, now } = await seatWithPhone();
    const sms = fakeSms();

    expect(await handleSmsKeyword(db, text(PHONE, "C", now), { now, sms: sms.provider })).toBe(
      "awaiting_confirmation",
    );

    expect(await statusOf(bookingId)).toBe("booked");
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]?.to).toBe(PHONE);
    expect(sms.sent[0]?.body).toContain(reef.title);
    expect(sms.sent[0]?.body.startsWith(`${shop.name}:`)).toBe(true);
    expect(sms.sent[0]?.body).toMatch(CODE);
    const [row] = await db
      .select({ channel: inboundMessages.channel, keywordIntent: inboundMessages.keywordIntent })
      .from(inboundMessages)
      .where(and(eq(inboundMessages.shopId, shop.id), eq(inboundMessages.body, "C")));
    expect(row).toEqual({ channel: "sms", keywordIntent: "cancel" });
  });

  it("releases the seat when the code it sent comes back from the same phone", async () => {
    const { db, shop, bookingId, now } = await seatWithPhone();
    const sms = fakeSms();
    await handleSmsKeyword(db, text(PHONE, "C", now), { now, sms: sms.provider });
    const code = sms.sent[0]?.body.match(CODE)?.[0];
    if (!code) throw new Error("no code texted");

    const later = new Date(now.getTime() + 60_000);
    expect(
      await handleSmsKeyword(db, text(PHONE, code.toLowerCase(), later), {
        now: later,
        sms: sms.provider,
      }),
    ).toBe("cancelled");

    expect(await statusOf(bookingId)).toBe("cancelled");
    expect(sms.sent).toHaveLength(2);
    expect(sms.sent[1]?.to).toBe(PHONE);
    expect(sms.sent[1]?.body.startsWith(`${shop.name}:`)).toBe(true);
  });

  it("does not release the seat for the code texted from another phone", async () => {
    const { db, bookingId, now } = await seatWithPhone();
    const sms = fakeSms();
    await handleSmsKeyword(db, text(PHONE, "C", now), { now, sms: sms.provider });
    const code = sms.sent[0]?.body.match(CODE)?.[0];
    if (!code) throw new Error("no code texted");

    expect(await handleSmsKeyword(db, text(STRANGER, code, now), { now, sms: sms.provider })).toBe(
      "no_shop",
    );
    expect(await statusOf(bookingId)).toBe("booked");
    expect(sms.sent).toHaveLength(1);
  });

  it("does not read a code nobody asked for with a C", async () => {
    const { db, bookingId, now } = await seatWithPhone();
    const sms = fakeSms();
    expect(await handleSmsKeyword(db, text(PHONE, "7KQ4XZ", now), { now, sms: sms.provider })).toBe(
      "no_shop",
    );
    expect(await statusOf(bookingId)).toBe("booked");
    expect(sms.sent).toHaveLength(0);
  });

  it("hands an M to the shop and leaves it waiting on a person", async () => {
    const { db, shop, bookingId, now } = await seatWithPhone();
    const sms = fakeSms();

    expect(await handleSmsKeyword(db, text(PHONE, "M", now), { now, sms: sms.provider })).toBe(
      "handed_off",
    );

    expect(await statusOf(bookingId)).toBe("booked");
    const [row] = await db
      .select({
        keywordIntent: inboundMessages.keywordIntent,
        answeredAt: inboundMessages.answeredAt,
      })
      .from(inboundMessages)
      .where(and(eq(inboundMessages.shopId, shop.id), eq(inboundMessages.body, "M")));
    expect(row).toEqual({ keywordIntent: "move", answeredAt: null });
  });

  it("files nothing for a phone no shop's diver holds", async () => {
    const { db, shop, now } = await seatWithPhone();
    const sms = fakeSms();
    expect(await handleSmsKeyword(db, text(STRANGER, "C", now), { now, sms: sms.provider })).toBe(
      "no_shop",
    );
    expect(
      await db
        .select({ id: inboundMessages.id })
        .from(inboundMessages)
        .where(and(eq(inboundMessages.shopId, shop.id), eq(inboundMessages.channel, "sms"))),
    ).toEqual([]);
    expect(sms.sent).toHaveLength(0);
  });

  it("acts once on a text SNS delivers twice", async () => {
    const { db, shop, now } = await seatWithPhone();
    const sms = fakeSms();
    const once = text(PHONE, "C", now);
    await handleSmsKeyword(db, once, { now, sms: sms.provider });

    expect(await handleSmsKeyword(db, once, { now, sms: sms.provider })).toBe("duplicate");
    expect(sms.sent).toHaveLength(1);
    expect(
      await db
        .select({ id: staffReplies.id })
        .from(staffReplies)
        .where(and(eq(staffReplies.shopId, shop.id), eq(staffReplies.channel, "sms"))),
    ).toHaveLength(1);
  });

  describe("a delivery that fails before acting", () => {
    async function codeThatFails() {
      const seat = await seatWithPhone();
      const { db, now } = seat;
      const sms = fakeSms();
      await handleSmsKeyword(db, text(PHONE, "C", now), { now, sms: sms.provider });
      const code = sms.sent[0]?.body.match(CODE)?.[0] ?? "";
      const reply = text(PHONE, code, new Date(now.getTime() + 60_000));
      await db.execute(
        sql`create function refuse_cancel() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
      );
      await db.execute(
        sql`create trigger refuse_cancel before update on inbound_messages for each row when (new.keyword_intent = 'confirm') execute function refuse_cancel()`,
      );
      await expect(handleSmsKeyword(db, reply, { now, sms: sms.provider })).rejects.toThrow();
      await db.execute(sql`drop function refuse_cancel() cascade`);
      const filed = await db
        .select({ body: inboundMessages.body, answeredAt: inboundMessages.answeredAt })
        .from(inboundMessages)
        .where(eq(inboundMessages.providerMessageId, reply.providerMessageId));
      expect(filed).toEqual([{ body: code, answeredAt: null }]);
      expect(await statusOf(seat.bookingId)).toBe("booked");
      return { ...seat, sms, reply };
    }

    it("is finished by the next one, once", async () => {
      const { db, now, bookingId, sms, reply } = await codeThatFails();
      expect(await handleSmsKeyword(db, reply, { now, sms: sms.provider })).toBe("cancelled");
      expect(await statusOf(bookingId)).toBe("cancelled");
      expect(await handleSmsKeyword(db, reply, { now, sms: sms.provider })).toBe("duplicate");
      expect(sms.sent).toHaveLength(2);
    });

    it("is left to the shop once somebody answered it, or more than an hour on", async () => {
      const { db, shop, now, bookingId, sms, reply } = await codeThatFails();
      const late = new Date(now.getTime() + 2 * HOUR_MS);
      const same = { ...reply, senderShopId: shop.id };
      expect(await handleSmsKeyword(db, same, { now: late, sms: sms.provider })).toBe("duplicate");
      await db
        .update(inboundMessages)
        .set({ answeredAt: now })
        .where(
          and(
            eq(inboundMessages.shopId, shop.id),
            eq(inboundMessages.providerMessageId, reply.providerMessageId),
          ),
        );
      expect(await handleSmsKeyword(db, reply, { now, sms: sms.provider })).toBe("duplicate");
      expect(await statusOf(bookingId)).toBe("booked");
      expect(sms.sent).toHaveLength(1);
    });
  });

  describe("from a diver holding two departures", () => {
    async function departure(title: string, startsAt: Date) {
      const trip = await insertTrip(ctx.db, ctx.shop.id, {
        title,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
        capacity: 8,
      });
      return trip;
    }

    async function twoSeats() {
      const first = await seatWithPhone();
      const { db, shop, now } = first;
      const other = await departure("Second Boat", new Date(now.getTime() + 3 * DAY_MS));
      const second = await createBookingParty(db, [
        {
          actor: "staff",
          shopId: shop.id,
          tripId: other.id,
          fullName: "Tess Text",
          email: "tess-text@example.com",
        },
      ]);
      if (!second.ok) throw new Error(`booking failed: ${second.reason}`);
      const otherBookingId = second.bookings[0].bookingId;
      const reminded = (
        bookingId: string,
        hoursAgo: number,
        row: Partial<typeof notificationDeliveries.$inferInsert> = {},
      ) =>
        db.insert(notificationDeliveries).values({
          shopId: shop.id,
          bookingId,
          kind: "trip_reminder_7d",
          channel: "sms",
          status: "sent",
          attemptedAt: new Date(now.getTime() - hoursAgo * HOUR_MS),
          ...row,
        });
      const sms = fakeSms();
      const textC = () => handleSmsKeyword(db, text(PHONE, "C", now), { now, sms: sms.provider });
      return { ...first, other, otherBookingId, reminded, sms, textC };
    }

    it("offers the departure the last reminder was about, and releases only that one", async () => {
      const f = await twoSeats();
      await f.reminded(f.bookingId, 30);
      await f.reminded(f.otherBookingId, 2);

      expect(await f.textC()).toBe("awaiting_confirmation");
      expect(f.sms.sent[0]?.body).toContain(f.other.title);
      expect(await statusOf(f.bookingId)).toBe("booked");
      expect(await statusOf(f.otherBookingId)).toBe("booked");

      const code = f.sms.sent[0]?.body.match(CODE)?.[0];
      if (!code) throw new Error("no code texted");
      expect(
        await handleSmsKeyword(f.db, text(PHONE, code, f.now), { now: f.now, sms: f.sms.provider }),
      ).toBe("cancelled");
      expect(await statusOf(f.otherBookingId)).toBe("cancelled");
      expect(await statusOf(f.bookingId)).toBe("booked");
    });

    it("hands over with no reminder", async () => {
      const f = await twoSeats();
      expect(await f.textC()).toBe("ambiguous");
      expect(f.sms.sent[0]?.body).not.toMatch(CODE);
    });

    it.each([
      ["past its lead window", 200, {}],
      ["by email only", 2, { channel: "email" }],
      ["that never went", 2, { status: "failed" }],
      ["for a date the departure moved from", 2, { supersededAt: new Date(0) }],
      ["of another kind", 2, { kind: "booking_confirmation" }],
      ["sent after the text", -1, {}],
    ] as const)("hands over with a reminder %s", async (_case, hoursAgo, row) => {
      const f = await twoSeats();
      await f.reminded(f.otherBookingId, hoursAgo, row);
      expect(await f.textC()).toBe("ambiguous");
    });

    it.each([
      [0, "ambiguous"],
      [5, "ambiguous"],
      [6, "awaiting_confirmation"],
    ] as const)("with reminders %i minutes apart answers %s", async (minutes, outcome) => {
      const f = await twoSeats();
      await f.reminded(f.bookingId, 2 + minutes / 60);
      await f.reminded(f.otherBookingId, 2);
      expect(await f.textC()).toBe(outcome);
    });

    it("hands over when one departure was texted twice since the other's, minutes apart", async () => {
      const f = await twoSeats();
      await f.reminded(f.bookingId, 2 + 3 / 60);
      await f.reminded(f.otherBookingId, 2 + 1 / 60);
      await f.reminded(f.otherBookingId, 2, { kind: "trip_reminder_24h" });
      expect(await f.textC()).toBe("ambiguous");
    });

    it("hands over when the last reminder was for a seat the diver no longer holds", async () => {
      const f = await twoSeats();
      const third = await departure("Third Boat", new Date(f.now.getTime() + 4 * DAY_MS));
      const gone = await createBookingParty(f.db, [
        {
          actor: "staff",
          shopId: f.shop.id,
          tripId: third.id,
          fullName: "Tess Text",
          email: "tess-text@example.com",
        },
      ]);
      if (!gone.ok) throw new Error(`booking failed: ${gone.reason}`);
      const goneId = gone.bookings[0].bookingId;
      await f.reminded(f.bookingId, 30);
      await f.reminded(goneId, 2);
      await f.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, goneId));
      expect(await f.textC()).toBe("ambiguous");
    });
  });
});
