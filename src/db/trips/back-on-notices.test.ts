import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { undoHeldSend } from "@/db/messages/held-sends";
import { bookings, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import type { BackOnNoticePayload } from "@/lib/messages/held-sends";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { heldRows } from "@/test/held-sends";
import { setBookingPayment } from "@/test/seat-payment";
import { backOnOffer, holdBackOnNotice, sendBackOnNotices } from "./back-on-notices";
import { createTrip, reinstateTrip, setTripStatus } from "./trips";

const ctx = fileScopedShopContext({ realShop: true });
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("APP_HOST", "https://diveday.example");
});

async function backOn() {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 30 * HOUR);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Back On Two-Tank",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  const seat = { actor: "staff" as const, shopId: shop.id, tripId: trip.id };
  const party = await createBookingParty(db, [
    { ...seat, fullName: "Lucía Ruiz", email: "lucia@example.test" },
    { ...seat, fullName: "Phone Only Pete" },
    { ...seat, fullName: "Refunded Rae", email: "rae@example.test" },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  await db
    .update(peopleWithRemoved)
    .set({ locale: "es-ES" })
    .where(eq(peopleWithRemoved.email, "lucia@example.test"));
  await db
    .update(peopleWithRemoved)
    .set({ phone: "+13055550301" })
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Phone Only Pete")),
    );
  const refunded = party.bookings.at(2);
  if (!refunded) throw new Error("the party lost a seat");
  const payment = { shopId: shop.id, bookingId: refunded.bookingId, currency: "usd" as const };
  await setBookingPayment(db, { ...payment, status: "paid", amountCents: 12_000 });
  await setBookingPayment(db, { ...payment, status: "refunded", amountCents: 0 });
  await setTripStatus(db, {
    shopId: shop.id,
    tripId: trip.id,
    status: "cancelled",
    actorPersonId: null,
  });
  await reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });
  return { trip, payload: await payloadFor(trip.id) };
}

async function payloadFor(tripId: string): Promise<BackOnNoticePayload> {
  const [row] = await ctx.db
    .select({ since: tripsWithDeleted.backOnUntoldAt })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.id, tripId));
  if (!row?.since) throw new Error("the departure is not waiting to be told");
  return { kind: "back_on_notice", tripId, backOnAt: row.since.toISOString() };
}

async function send(payload: BackOnNoticePayload) {
  const email = fakeEmail();
  const sms = fakeSms();
  const outcome = await sendBackOnNotices(ctx.db, ctx.shop.id, payload, {
    provider: email.provider,
    texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
  });
  return { outcome, emails: email.sent, texts: sms.sent };
}

describe("telling divers a called-off departure is back on (H-20261224-back-on-notices)", () => {
  it("offers the divers still paid up, and counts the refunded ones apart", async () => {
    const { trip } = await backOn();
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toEqual({
      toTell: 2,
      refunded: 1,
      unconfirmed: 0,
    });
  });

  it("emails in the diver's language, texts a phone-only diver, and skips the refunded one", async () => {
    const { payload } = await backOn();
    const { outcome, emails, texts } = await send(payload);
    expect(outcome).toEqual({ told: 2, failed: 0 });
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      kind: "trip_back_on",
      to: "lucia@example.test",
      locale: "es-ES",
    });
    expect(texts.map((text) => text.to)).toEqual(["+13055550301"]);
  });

  it("tells everyone once, however many holds were made", async () => {
    const { trip, payload } = await backOn();
    await send(payload);
    expect((await send(payload)).outcome).toEqual({ told: 0, failed: 0 });
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toBeNull();
  });

  it("tells nobody when the departure is called off again during the hold", async () => {
    const { trip, payload } = await backOn();
    await setTripStatus(ctx.db, {
      shopId: ctx.shop.id,
      tripId: trip.id,
      status: "cancelled",
      actorPersonId: null,
    });
    expect((await send(payload)).outcome).toEqual({ told: 0, failed: 0 });
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toBeNull();
  });

  it("still says who to call when every diver was refunded or is unconfirmed", async () => {
    const { trip } = await backOn();
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.tripId, trip.id));
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toEqual({
      toTell: 0,
      refunded: 1,
      unconfirmed: 2,
    });
  });

  it("waits for a conditions hold to be lifted", async () => {
    const { trip, payload } = await backOn();
    const hold = (conditionsHold: boolean) =>
      ctx.db
        .update(tripsWithDeleted)
        .set({ conditionsHold })
        .where(eq(tripsWithDeleted.id, trip.id));
    await hold(true);
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toBeNull();
    expect((await send(payload)).outcome).toEqual({ told: 0, failed: 0 });
    await hold(false);
    expect((await send(payload)).outcome.told).toBe(2);
  });

  it("leaves out a diver who booked after it was back on", async () => {
    const { trip, payload } = await backOn();
    const late = await createBookingParty(ctx.db, [
      {
        actor: "staff",
        shopId: ctx.shop.id,
        tripId: trip.id,
        fullName: "New Nina",
        email: "nina@example.test",
      },
    ]);
    if (!late.ok) throw new Error(`booking failed: ${late.reason}`);
    await ctx.db
      .update(bookings)
      .set({ createdAt: new Date(nowDate().getTime() + HOUR) })
      .where(eq(bookings.id, late.bookings[0].bookingId));
    expect((await send(payload)).emails.map((mail) => "to" in mail && mail.to)).toEqual([
      "lucia@example.test",
    ]);
  });

  it("takes the message back with one Undo however often it was held", async () => {
    const { trip } = await backOn();
    const ask = { shopId: ctx.shop.id, tripId: trip.id, actorPersonId: null };
    await holdBackOnNotice(ctx.db, ask);
    const second = await holdBackOnNotice(ctx.db, ask);
    if (!second) throw new Error("nothing was held");
    expect(await undoHeldSend(ctx.db, ctx.shop.id, second.id)).toBe(true);
    expect(await heldRows(ctx.db, { shopId: ctx.shop.id })).toEqual([]);
  });

  it("does not offer it again when a stale page taps Reinstate twice", async () => {
    const { trip, payload } = await backOn();
    await send(payload);
    await reinstateTrip(ctx.db, { shopId: ctx.shop.id, tripId: trip.id, actorPersonId: null });
    expect(await backOnOffer(ctx.db, ctx.shop.id, trip.id)).toBeNull();
  });
});
