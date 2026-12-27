import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  cancelBooking,
  createBookingParty,
  moveBooking,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { peopleWithRemoved, tripBlowoutDivers, tripsWithDeleted } from "@/db/schema";
import { refundCancelledSeat } from "@/features/money/owed-cancellation-refunds";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail, fakeSms } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  callTripBlowout,
  getTripBlowout,
  listDayBlowoutDepartures,
  resumeTripBlowout,
} from "./blowouts";
import { blowoutSends, HOUR, ORIGIN } from "./blowouts.test-support";
import { createTrip, setTripStatus } from "./trips";
import { reinstateTrip } from "./trips-minimum";

const ctx = fileScopedShopContext({ realShop: true });

beforeEach(() => {
  vi.stubEnv("APP_HOST", ORIGIN);
});

type WhileSending = (at: {
  tripId: string;
  ownerId: string;
  untold: () => string;
}) => Promise<void>;

async function departure(title: string) {
  const now = nowDate();
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt: new Date(now.getTime() + 20 * HOUR),
    endsAt: new Date(now.getTime() + 24 * HOUR),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("no trip");
  return trip;
}

async function calledOffWhile(sending: WhileSending) {
  const { db, shop } = ctx;
  const trip = await departure("Reef");
  const party = await createBookingParty(
    db,
    ["ana", "ben"].map((name) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId: trip.id,
      fullName: name,
      email: `${name}@example.com`,
    })),
  );
  if (!party.ok) throw new Error(party.reason);
  await upsertShopStripeAccount(db, shop.id, "acct_review");
  await setShopStripeAccountStatus(db, "acct_review", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  for (const { bookingId } of party.bookings) {
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      amountCents: 12_000,
      currency: "usd",
      provider: "stripe",
      providerRef: `cs_${bookingId}`,
    });
  }
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
    );
  if (!owner) throw new Error("no owner");
  await db
    .update(peopleWithRemoved)
    .set({ phone: "+13055550201" })
    .where(
      inArray(
        peopleWithRemoved.id,
        party.bookings.map((seat) => seat.personId),
      ),
    );
  const email = fakeEmail();
  const { sms, texts } = texting();
  let interrupted = false;
  const provider: NotificationProvider = {
    ...email.provider,
    send: async (notification, ...rest) => {
      if (!interrupted) {
        interrupted = true;
        const untold = () => {
          const seat = party.bookings.find(
            ({ bookingId }) =>
              !("bookingId" in notification) || bookingId !== notification.bookingId,
          );
          if (!seat) throw new Error("everyone was told");
          return seat.bookingId;
        };
        await sending({ tripId: trip.id, ownerId: owner.id, untold });
      }
      return email.provider.send(notification, ...rest);
    },
  };
  const asked = (tripId: string) => ({
    shopId: shop.id,
    tripId,
    calledByPersonId: owner.id,
    provider,
    checkout: fakeCheckout(),
    texts,
  });
  const call = (tripId: string) => callTripBlowout(db, asked(tripId));
  const retry = (tripId: string) => resumeTripBlowout(db, asked(tripId));
  await call(trip.id);
  const held = async () => {
    const seats: string[] = [];
    for (const { bookingId } of party.bookings) {
      const payment = await getBookingPayment(db, shop.id, bookingId);
      if (payment?.status === "paid") seats.push(bookingId);
    }
    return seats;
  };
  return { tripId: trip.id, sent: email.sent, sms, call, retry, held };
}

const reinstated: WhileSending = async ({ tripId, ownerId }) => {
  const outcome = await reinstateTrip(ctx.db, {
    shopId: ctx.shop.id,
    tripId,
    actorPersonId: ownerId,
  });
  if (!outcome.ok) throw new Error(outcome.reason);
};

const secondDiverMoved =
  (toTripId: string): WhileSending =>
  async ({ tripId, untold }) => {
    const outcome = await moveBooking(ctx.db, {
      shopId: ctx.shop.id,
      fromTripId: tripId,
      toTripId,
      bookingId: untold(),
    });
    if (!outcome.ok) throw new Error(outcome.reason);
  };

const toldAbout = (sent: Notification[], bookingId: string) =>
  blowoutSends(sent).filter((mail) => mail.bookingId === bookingId);

const unsentOnDay = async (tripId: string) => {
  const from = nowDate();
  const to = new Date(from.getTime() + 48 * HOUR);
  const days = await listDayBlowoutDepartures(ctx.db, ctx.shop.id, { from, to });
  return days.find((row) => row.id === tripId)?.unsent;
};

const recordOf = async (tripId: string) => {
  const record = await getTripBlowout(ctx.db, ctx.shop.id, tripId);
  if (!record) throw new Error("no record");
  return record;
};

const messageOf = async (bookingId: string) => {
  const [row] = await ctx.db
    .select({ status: tripBlowoutDivers.messageStatus })
    .from(tripBlowoutDivers)
    .where(eq(tripBlowoutDivers.bookingId, bookingId));
  return row?.status;
};

const messageIs = (bookingId: string, messageStatus: "failed" | "sending") =>
  ctx.db
    .update(tripBlowoutDivers)
    .set({ messageStatus })
    .where(eq(tripBlowoutDivers.bookingId, bookingId));

const texting = () => {
  const sms = fakeSms();
  return { sms, texts: { smsProvider: sms.provider, whatsAppProviders: new Map() } };
};

it("tells a diver nothing when their boat is back on, then refunds and tells them if it is called off again", async () => {
  const { tripId, call, sent, sms, held } = await calledOffWhile(reinstated);
  const [kept, ...others] = await held();
  if (!kept) throw new Error("no fare was kept");
  expect(others).toEqual([]);
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(sms.sent).toHaveLength(1);

  await call(tripId);
  expect(await held()).toEqual([]);
  expect(toldAbout(sent, kept).map((mail) => mail.paymentStory)).toEqual(["refunded"]);
  expect(sms.sent).toHaveLength(2);
});

it("tells a moved diver nothing about the old boat, and refunds and tells them if the new one is called off", async () => {
  const other = await departure("Wreck");
  const { tripId, call, sent, sms, held } = await calledOffWhile(secondDiverMoved(other.id));
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(sms.sent).toHaveLength(1);
  const old = await getTripBlowout(ctx.db, ctx.shop.id, tripId);
  expect(old?.divers.map((diver) => diver.messageStatus)).toEqual(["sent"]);
  expect(old?.unsent).toBe(0);
  expect(await unsentOnDay(tripId)).toBe(0);

  await call(other.id);
  expect(await held()).toEqual([]);
  expect(toldAbout(sent, kept).map((mail) => mail.tripTitle)).toEqual(["Wreck"]);
});

it.each(["pending", "failed", "sending"] as const)(
  "refuses to retry a %s message once the boat is back on, and offers no retry",
  async (messageStatus) => {
    const { tripId, retry, sent, sms, held } = await calledOffWhile(reinstated);
    const [kept] = await held();
    if (!kept) throw new Error("no fare was kept");
    if (messageStatus !== "pending") await messageIs(kept, messageStatus);
    expect((await recordOf(tripId)).unsent).toBe(0);
    expect(await unsentOnDay(tripId)).toBe(0);

    expect(await retry(tripId)).toEqual({ ok: false, reason: "trip_scheduled" });
    const [trip] = await ctx.db
      .select({ status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, tripId));
    expect(trip?.status).toBe("scheduled");
    expect(await held()).toEqual([kept]);
    expect(toldAbout(sent, kept)).toEqual([]);
    expect(sms.sent).toHaveLength(1);
    expect(await messageOf(kept)).toBe(messageStatus);
  },
);

it("retries only the divers still on a boat that is still off, and offers it while one is untold", async () => {
  const { db, shop } = ctx;
  const { tripId, call, retry, sent, held } = await calledOffWhile(reinstated);
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await call(tripId);
  await messageIs(kept, "failed");
  expect((await recordOf(tripId)).unsent).toBe(1);
  expect(await unsentOnDay(tripId)).toBe(1);

  expect(await retry(tripId)).toMatchObject({ ok: true, resumed: true, sent: 1 });
  expect(toldAbout(sent, kept)).toHaveLength(2);
  expect((await recordOf(tripId)).unsent).toBe(0);

  await messageIs(kept, "failed");
  await cancelBooking(db, shop.id, kept);
  expect((await recordOf(tripId)).unsent).toBe(0);
  expect(await unsentOnDay(tripId)).toBe(0);
  await retry(tripId);
  expect(await messageOf(kept)).toBe("failed");
  expect(toldAbout(sent, kept)).toHaveLength(2);
});

it("leaves a diver who canceled past the window alone when the trip is called off again", async () => {
  const { db, shop } = ctx;
  const { tripId, call, sent, held } = await calledOffWhile(reinstated);
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await db
    .update(tripsWithDeleted)
    .set({ cancellationWindowHours: 48 })
    .where(eq(tripsWithDeleted.id, tripId));
  expect((await selfCancelBooking(db, { shopId: shop.id, bookingId: kept })).ok).toBe(true);
  expect(
    await refundCancelledSeat(
      db,
      { shopId: shop.id, bookingId: kept, by: "diver" },
      fakeCheckout(),
    ),
  ).toEqual({ status: "forfeit" });

  await call(tripId);
  expect(toldAbout(sent, kept)).toEqual([]);
  expect(await held()).toEqual([kept]);
  const record = await recordOf(tripId);
  expect(record.unsent).toBe(0);
  expect(record.divers.map((diver) => diver.bookingId)).not.toContain(kept);
});

it("never tells a moved diver the old boat is off when the old call is worked again", async () => {
  const other = await departure("Wreck");
  const { tripId, call, retry, sent, held } = await calledOffWhile(secondDiverMoved(other.id));
  const [kept] = await held();
  if (!kept) throw new Error("no fare was kept");
  await setTripStatus(ctx.db, {
    shopId: ctx.shop.id,
    tripId: other.id,
    status: "cancelled",
  });
  await call(tripId);
  await retry(tripId);
  expect(toldAbout(sent, kept)).toEqual([]);
});
