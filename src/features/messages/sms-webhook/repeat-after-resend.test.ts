import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { DAY_MS, HOUR_MS } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertTrip } from "@/test/rows";
import { handleSmsKeyword } from "./keyword-reply";

const ctx = fileScopedShopContext({ realShop: true });
const PHONE = "+13055550707";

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

async function failing(intent: "confirm" | "late", run: () => Promise<unknown>) {
  const { db } = ctx;
  await db.execute(
    sql`create function refuse_act() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await db.execute(
    sql.raw(
      `create trigger refuse_act before update on inbound_messages for each row when (new.keyword_intent = '${intent}') execute function refuse_act()`,
    ),
  );
  await expect(run()).rejects.toThrow();
  await db.execute(sql`drop function refuse_act() cascade`);
}

async function lateThatFails() {
  const { db, shop, reef, bookingId } = await seatWithPhone();
  const tonight = await insertTrip(db, shop.id, {
    title: "Night dive",
    startsAt: new Date(reef.startsAt.getTime() + 10 * HOUR_MS),
    endsAt: new Date(reef.startsAt.getTime() + 13 * HOUR_MS),
    capacity: 8,
  });
  const second = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: tonight.id,
      fullName: "Tess Text",
      email: "tess-text@example.com",
    },
  ]);
  if (!second.ok) throw new Error(second.reason);
  const sms = fakeSms();
  const said = new Date(reef.startsAt.getTime() - 25 * 60_000);
  const late = { ...text(PHONE, "LATE", said), senderShopId: shop.id };
  await failing("late", () => handleSmsKeyword(db, late, { now: said, sms: sms.provider }));
  return { reef, bookingId, tonightId: second.bookings[0].bookingId, late, sms };
}

async function lateSince(bookingId: string) {
  const [row] = await ctx.db
    .select({ at: bookings.runningLateAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return row?.at ?? null;
}

describe("a repeat delivery after the diver has moved on", () => {
  for (const withShop of [false, true]) {
    it(`never says "nothing has changed" once the code sent again released the seat (sender shop ${withShop})`, async () => {
      const { db, shop, bookingId, now } = await seatWithPhone();
      const sms = fakeSms();
      const from = withShop ? { senderShopId: shop.id } : {};
      await handleSmsKeyword(db, { ...text(PHONE, "C", now), ...from }, { now, sms: sms.provider });
      const code = sms.sent[0]?.body.match(CODE)?.[0] ?? "";
      const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
      const lost = { ...text(PHONE, code, at(1)), ...from };
      await failing("confirm", () => handleSmsKeyword(db, lost, { now: at(1), sms: sms.provider }));
      // No answer came, so the diver sends the code again, and it works.
      const again = { ...text(PHONE, code, at(3)), ...from };
      expect(await handleSmsKeyword(db, again, { now: at(3), sms: sms.provider })).toBe(
        "cancelled",
      );
      expect(await statusOf(bookingId)).toBe("cancelled");
      const told = sms.sent.length;
      // The provider repeats the first one.
      await handleSmsKeyword(db, lost, { now: at(5), sms: sms.provider });
      expect(sms.sent.slice(told).map((m) => m.body)).toEqual([]);
    });
  }

  it("never marks tonight's boat late for a message about this morning", async () => {
    const { reef, bookingId, tonightId, late, sms } = await lateThatFails();
    // They walk in and are checked in; then the provider repeats the message.
    await markArrived(ctx.db, bookingId, {
      occurredAt: new Date(reef.startsAt.getTime() - 10 * 60_000),
    });
    const repeat = new Date(reef.startsAt.getTime() - 5 * 60_000);
    await handleSmsKeyword(ctx.db, late, { now: repeat, sms: sms.provider });
    expect(await lateSince(tonightId)).toBeNull();
  });

  it("never marks tonight's boat late once the morning boat has left without the diver", async () => {
    const { reef, tonightId, late, sms } = await lateThatFails();
    const repeat = new Date(reef.startsAt.getTime() + 30 * 60_000);
    await handleSmsKeyword(ctx.db, late, { now: repeat, sms: sms.provider });
    expect(await lateSince(tonightId)).toBeNull();
  });

  it("marks the morning boat late from when the diver said so", async () => {
    const { reef, bookingId, tonightId, late, sms } = await lateThatFails();
    const repeat = new Date(reef.startsAt.getTime() - 15 * 60_000);
    expect(await handleSmsKeyword(ctx.db, late, { now: repeat, sms: sms.provider })).toBe(
      "running_late",
    );
    expect(await lateSince(bookingId)).toEqual(late.receivedAt);
    expect(await lateSince(tonightId)).toBeNull();
  });
});
