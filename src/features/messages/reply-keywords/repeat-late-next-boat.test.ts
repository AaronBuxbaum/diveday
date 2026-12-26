import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { callTripBlowout } from "@/db/trips/blowouts/call";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { DAY_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { insertTrip } from "@/test/rows";
import { receiveInboundMessage } from "./receive";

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

/** An emailed LATE for the morning boat whose first delivery fails; the diver also holds a night dive. */
async function lateThatFails() {
  const { db, shop, reef, bookingId } = await seatWithPhone();
  const minute = (m: number) => new Date(reef.startsAt.getTime() + m * 60_000);
  const tonight = await insertTrip(db, shop.id, {
    title: "Night dive",
    startsAt: minute(600),
    endsAt: minute(780),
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
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
    );
  if (!owner) throw new Error("no owner");
  const deliver = (now: Date) =>
    receiveInboundMessage(
      db,
      {
        shopId: shop.id,
        channel: "email",
        fromAddress: "tess-text@example.com",
        body: "LATE",
        receivedAt: minute(-25),
        providerMessageId: "late-lost",
        senderAuthenticated: true,
      },
      { now, provider: fakeEmail().provider },
    );
  await db.execute(
    sql`create function refuse_act() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await db.execute(
    sql`create trigger refuse_act before update on inbound_messages for each row when (new.keyword_intent = 'late') execute function refuse_act()`,
  );
  await expect(deliver(minute(-25))).rejects.toThrow();
  await db.execute(sql`drop function refuse_act() cascade`);
  const tonightLate = async () => {
    const [row] = await db
      .select({ at: bookings.runningLateAt })
      .from(bookings)
      .where(eq(bookings.id, second.bookings[0].bookingId));
    return row?.at ?? null;
  };
  return { db, shop, reef, bookingId, ownerId: owner.id, minute, deliver, tonightLate };
}

describe("a LATE repeated after the morning seat closed", () => {
  it("leaves the night dive alone when the desk marked the diver a no-show", async () => {
    const f = await lateThatFails();
    const marked = await markBookingNoShow(f.db, {
      shopId: f.shop.id,
      bookingId: f.bookingId,
      recordedByPersonId: f.ownerId,
      now: f.minute(10),
    });
    expect(marked.ok).toBe(true);
    await f.deliver(f.minute(20));
    expect(await f.tonightLate()).toBeNull();
  });

  it("leaves the night dive alone when the morning boat was called off", async () => {
    const f = await lateThatFails();
    const off = await callTripBlowout(f.db, {
      shopId: f.shop.id,
      tripId: f.reef.id,
      calledByPersonId: f.ownerId,
      provider: fakeEmail().provider,
    });
    expect(off.ok).toBe(true);
    await f.deliver(f.minute(-10));
    expect(await f.tonightLate()).toBeNull();
  });
});
