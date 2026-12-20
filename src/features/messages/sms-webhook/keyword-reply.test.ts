import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { bookings, inboundMessages, peopleWithRemoved, staffReplies } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { DAY_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { handleSmsKeyword } from "./keyword-reply";

const ctx = fileScopedShopContext();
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
});
