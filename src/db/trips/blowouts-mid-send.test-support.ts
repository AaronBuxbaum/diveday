import { and, eq, inArray } from "drizzle-orm";
import { expect, vi } from "vitest";
import { createBookingParty, moveBooking } from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  type BlowoutMessageStatus,
  people,
  peopleWithRemoved,
  tripBlowoutDivers,
} from "@/db/schema";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import type { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail, fakeSms } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  callTripBlowout,
  getTripBlowout,
  listDayBlowoutDepartures,
  resumeTripBlowout,
} from "./blowouts";
import { blowoutSends, HOUR } from "./blowouts.test-support";
import { createTrip } from "./trips";
import { reinstateTrip } from "./trips-minimum";

type WhileSending = (at: {
  tripId: string;
  ownerId: string;
  untold: () => string;
  call: (tripId: string) => ReturnType<typeof callTripBlowout>;
}) => Promise<void>;

export const toldAbout = (sent: Notification[], bookingId: string) =>
  blowoutSends(sent).filter((mail) => mail.bookingId === bookingId);

const texting = () => {
  const sms = fakeSms();
  return { sms, texts: { smsProvider: sms.provider, whatsAppProviders: new Map() } };
};

export function callOffsMidSend(ctx: ReturnType<typeof fileScopedShopContext>) {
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
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.shopId, shop.id), eq(people.fullName, "Dana Reyes")));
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
    let brokeWhileSending: unknown = null;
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
          try {
            await sending({ tripId: trip.id, ownerId: owner.id, untold, call });
          } catch (error) {
            brokeWhileSending = error;
            throw error;
          }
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
    const logged = vi.spyOn(console, "error");
    const first = await call(trip.id);
    const errors = logged.mock.calls.join("\n");
    logged.mockRestore();
    expect({ first, brokeWhileSending }, errors).toMatchObject({
      first: { ok: true, failed: 0, queued: 0 },
      brokeWhileSending: null,
    });
    const follower = party.bookings[1]?.bookingId;
    if (!follower) throw new Error("no second diver");
    const held = async () => {
      const seats: string[] = [];
      for (const { bookingId } of party.bookings) {
        const payment = await getBookingPayment(db, shop.id, bookingId);
        if (payment?.status === "paid") seats.push(bookingId);
      }
      return seats;
    };
    return { tripId: trip.id, follower, sent: email.sent, sms, call, retry, held };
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

  return { departure, calledOffWhile, reinstated, secondDiverMoved };
}

export function blowoutState(ctx: ReturnType<typeof fileScopedShopContext>) {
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

  const messageIs = (bookingId: string, messageStatus: BlowoutMessageStatus) =>
    ctx.db
      .update(tripBlowoutDivers)
      .set({ messageStatus })
      .where(eq(tripBlowoutDivers.bookingId, bookingId));

  return { unsentOnDay, recordOf, messageOf, messageIs };
}
