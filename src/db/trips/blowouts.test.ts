import { and, eq, like } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { drainNotificationRetries } from "@/db/messages/notifications";
import { refundBookingsForShopCancelledTrip } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  notificationSendQueue,
  peopleWithRemoved,
  tripsWithDeleted as tripsTable,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail, fakeSms } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  callDayBlowout,
  callTripBlowout,
  getTripBlowout,
  resumeTripBlowout,
  tripBlowoutCause,
} from "./blowouts";
import { blowoutSends, HOUR, ORIGIN } from "./blowouts.test-support";
import { createTrip } from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext({ realShop: true });

beforeEach(() => {
  vi.stubEnv("APP_HOST", ORIGIN);
});

type Ctx = Awaited<ReturnType<typeof context>>;

/**
 * A fresh charter departing tomorrow with a controllable roster, inside the
 * seeded Blue Mantis world (whose upcoming schedule provides the rebooking
 * candidates), plus the seeded owner as the staff member making the call.
 */
async function context(
  divers: { fullName: string; email?: string }[] = [],
  { fresh = false }: { fresh?: boolean } = {},
) {
  // `fresh`: a database of its own, for the one test whose subject is two calls
  // racing — under the file's transaction each call's own transaction would be
  // an interleaved savepoint on one handle, which is not the thing under test.
  const { db, shop } = fresh ? await seededShopContext() : fileCtx;
  const now = nowDate();
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Storm-Test Two-Tank",
    startsAt: new Date(now.getTime() + 20 * HOUR),
    endsAt: new Date(now.getTime() + 24 * HOUR),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  const bookingIds: string[] = [];
  if (divers.length > 0) {
    const party = await createBookingParty(
      db,
      divers.map((diver) => ({
        actor: "staff" as const,
        shopId: shop.id,
        tripId: trip.id,
        fullName: diver.fullName,
        email: diver.email,
      })),
    );
    if (!party.ok) throw new Error(`test roster could not be booked: ${party.reason}`);
    bookingIds.push(...party.bookings.map((b) => b.bookingId));
  }
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")))
    .limit(1);
  if (!owner) throw new Error("seeded owner missing");
  return { db, shop, trip, bookingIds, now, ownerId: owner.id };
}

/** A payable shop, so the cascade has a card path to reverse a capture through. */
async function connectStripe(ctx: Ctx) {
  await upsertShopStripeAccount(ctx.db, ctx.shop.id, "acct_blowout");
  await setShopStripeAccountStatus(ctx.db, "acct_blowout", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
}

function callInput(ctx: Ctx, provider: ReturnType<typeof fakeEmail>["provider"]) {
  return {
    shopId: ctx.shop.id,
    tripId: ctx.trip.id,
    calledByPersonId: ctx.ownerId,
    provider,
  };
}

describe("callTripBlowout — the one-tap cascade", () => {
  it("cancels the trip, snapshots the roster, and sends each diver one message", async () => {
    const ctx = await context([
      { fullName: "Ada Storm", email: "ada.storm@example.com" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
    ]);
    const email = fakeEmail();
    const outcome = await callTripBlowout(ctx.db, callInput(ctx, email.provider));

    expect(outcome).toMatchObject({ ok: true, resumed: false, total: 2, sent: 2 });
    const [trip] = await ctx.db
      .select({ status: tripsTable.status })
      .from(tripsTable)
      .where(eq(tripsTable.id, ctx.trip.id));
    expect(trip.status).toBe("cancelled");

    const sends = blowoutSends(email.sent);
    expect(sends).toHaveLength(2);
    for (const send of sends) {
      // Alternatives are near-future public booking links — never the
      // cancelled trip itself, never more than the cap.
      expect(send.alternatives.length).toBeLessThanOrEqual(3);
      for (const alternative of send.alternatives) {
        expect(alternative.bookingUrl).toContain(`${ORIGIN}/s/${ctx.shop.slug}/trips/`);
        expect(alternative.bookingUrl).not.toContain(ctx.trip.id);
      }
      expect(send.scheduleUrl).toBe(`${ORIGIN}/s/${ctx.shop.slug}`);
      // These new-to-the-shop divers have no captured payment.
      expect(send.paymentStory).toBe("none");
    }

    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers).toHaveLength(2);
    expect(record?.divers.every((diver) => diver.messageStatus === "sent")).toBe(true);
    expect(record?.divers.every((diver) => diver.notifiedAt !== null)).toBe(true);
  });

  it("tells the divers in name order, whatever order they were booked in", async () => {
    const ctx = await context([
      { fullName: "Cleo Squall", email: "cleo.squall@example.com" },
      { fullName: "Ada Storm", email: "ada.storm@example.com" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
    ]);
    const [cleo, ada, ben] = ctx.bookingIds;
    const email = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    expect(blowoutSends(email.sent).map((send) => send.bookingId)).toEqual([ada, ben, cleo]);
  });

  it("is idempotent: calling again resumes and re-sends nobody", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const first = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, first.provider));
    expect(blowoutSends(first.sent)).toHaveLength(1);

    const second = fakeEmail();
    const outcome = await callTripBlowout(ctx.db, callInput(ctx, second.provider));
    expect(outcome).toMatchObject({ ok: true, resumed: true, total: 1, sent: 0 });
    expect(blowoutSends(second.sent)).toHaveLength(0);
  });

  it("a trip with zero bookings is a clean no-op cascade, not a crash", async () => {
    const ctx = await context([]);
    const email = fakeEmail();
    const outcome = await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    expect(outcome).toMatchObject({ ok: true, total: 0, sent: 0 });
    expect(email.sent).toHaveLength(0);
    const [trip] = await ctx.db
      .select({ status: tripsTable.status })
      .from(tripsTable)
      .where(eq(tripsTable.id, ctx.trip.id));
    expect(trip.status).toBe("cancelled");
    expect(await tripBlowoutCause(ctx.db, ctx.shop.id, ctx.trip.id)).toBe("weather");
  });

  it("refuses an unknown trip and another shop's trip id", async () => {
    const ctx = await context([]);
    const email = fakeEmail();
    expect(
      await callTripBlowout(ctx.db, {
        ...callInput(ctx, email.provider),
        tripId: "00000000-0000-4000-8000-000000000001",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      await callTripBlowout(ctx.db, {
        ...callInput(ctx, email.provider),
        shopId: "00000000-0000-4000-8000-000000000002",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("refuses to blow out a departed trip", async () => {
    const ctx = await context([]);
    await ctx.db
      .update(tripsTable)
      .set({
        startsAt: new Date(ctx.now.getTime() - 4 * HOUR),
        endsAt: new Date(ctx.now.getTime() - 1 * HOUR),
      })
      .where(eq(tripsTable.id, ctx.trip.id));
    const email = fakeEmail();
    expect(await callTripBlowout(ctx.db, callInput(ctx, email.provider))).toEqual({
      ok: false,
      reason: "trip_departed",
    });
    const [trip] = await ctx.db
      .select({ status: tripsTable.status })
      .from(tripsTable)
      .where(eq(tripsTable.id, ctx.trip.id));
    expect(trip.status).toBe("scheduled");
  });

  it("a diver with no email is surfaced as no_email, with offers still computed", async () => {
    const ctx = await context([
      { fullName: "Walk-In Wanda" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
    ]);
    const email = fakeEmail();
    const outcome = await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    expect(outcome).toMatchObject({ ok: true, total: 2, sent: 1, noEmail: 1 });
    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    const wanda = record?.divers.find((diver) => diver.fullName === "Walk-In Wanda");
    expect(wanda?.messageStatus).toBe("no_email");
    // Staff can still see what to offer her over the phone.
    expect(wanda?.offeredTrips.length).toBeGreaterThan(0);
  });
});

describe("callTripBlowout — the text (notifications-01)", () => {
  it("texts every diver with a phone, emailed or not, once, and says so on the record", async () => {
    const ctx = await context([
      { fullName: "Walk-In Wanda" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
    ]);
    await ctx.db
      .update(peopleWithRemoved)
      .set({ phone: "+13055550101" })
      .where(
        and(
          eq(peopleWithRemoved.shopId, ctx.shop.id),
          eq(peopleWithRemoved.fullName, "Walk-In Wanda"),
        ),
      );
    await ctx.db
      .update(peopleWithRemoved)
      .set({ phone: "+13055550102" })
      .where(eq(peopleWithRemoved.email, "ben.gale@example.com"));
    const sms = fakeSms();
    const input = {
      ...callInput(ctx, fakeEmail().provider),
      texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
    };
    const outcome = await callTripBlowout(ctx.db, input);
    expect(outcome).toMatchObject({ ok: true, sent: 1, noEmail: 1, texted: 2 });
    const mine = sms.sent.filter((m) => m.to.startsWith("+1305555010"));
    expect(mine).toHaveLength(2);
    expect(mine[0].body).toContain("Storm-Test Two-Tank");
    expect(mine[0].body).toContain(`${ORIGIN}/`);

    await resumeTripBlowout(ctx.db, input);
    expect(sms.sent.filter((m) => m.to.startsWith("+1305555010"))).toHaveLength(2);
    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers.every((diver) => diver.textedAt !== null)).toBe(true);
  });
});

describe("callTripBlowout — failure semantics (resume, never re-send)", () => {
  it("a mid-cascade hard failure leaves only that diver retryable, and resume sends only them", async () => {
    const ctx = await context([
      { fullName: "Ada Storm", email: "ada.storm@example.com" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
      { fullName: "Cy Reef", email: "cy.reef@example.com" },
    ]);
    const flaky = fakeEmail(undefined, {
      async send(notification) {
        if (notification.to === "ben.gale@example.com") {
          return { status: "failed", retryable: false, errorCode: "boom" };
        }
        return { status: "sent", providerMessageId: "em_ok" };
      },
    });
    const first = await callTripBlowout(ctx.db, callInput(ctx, flaky.provider));
    expect(first).toMatchObject({ ok: true, total: 3, sent: 2, failed: 1 });

    const healthy = fakeEmail();
    const second = await resumeTripBlowout(ctx.db, callInput(ctx, healthy.provider));
    expect(second).toMatchObject({ ok: true, resumed: true, total: 3, sent: 1 });
    const resent = blowoutSends(healthy.sent);
    expect(resent).toHaveLength(1);
    expect(resent[0].to).toBe("ben.gale@example.com");

    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers.every((diver) => diver.messageStatus === "sent")).toBe(true);
  });

  it("two concurrent calls claim each diver once — nobody is double-messaged", async () => {
    const ctx = await context(
      [
        { fullName: "Ada Storm", email: "ada.storm@example.com" },
        { fullName: "Ben Gale", email: "ben.gale@example.com" },
      ],
      { fresh: true },
    );
    const email = fakeEmail();
    const [first, second] = await Promise.all([
      callTripBlowout(ctx.db, callInput(ctx, email.provider)),
      callTripBlowout(ctx.db, callInput(ctx, email.provider)),
    ]);
    expect(first.ok && second.ok).toBe(true);
    // Between the two racing passes, each diver's message went out exactly once.
    expect(blowoutSends(email.sent)).toHaveLength(2);
    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers.every((diver) => diver.messageStatus === "sent")).toBe(true);
  });

  it("a retryable failure hands the send to the durable queue — resume never races it", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const down = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
    const first = await callTripBlowout(ctx.db, callInput(ctx, down.provider));
    expect(first).toMatchObject({ ok: true, total: 1, queued: 1 });

    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers[0].messageStatus).toBe("queued");
    const queueRows = await ctx.db
      .select()
      .from(notificationSendQueue)
      .where(like(notificationSendQueue.idempotencyKey, "trip-blowout/%"));
    expect(queueRows).toHaveLength(1);

    // A resume sends nothing new: the queue owns this diver's message now.
    const healthy = fakeEmail();
    const resumed = await resumeTripBlowout(ctx.db, callInput(ctx, healthy.provider));
    expect(resumed).toMatchObject({ ok: true, sent: 0, queued: 0, failed: 0 });
    expect(blowoutSends(healthy.sent)).toHaveLength(0);

    // The queue drain revives the payload (nested alternative dates included)
    // and delivers the one message.
    const drainProvider = fakeEmail();
    const summary = await drainNotificationRetries(ctx.db, {
      now: new Date(nowDate().getTime() + 2 * HOUR),
      provider: drainProvider.provider,
    });
    const drained = blowoutSends(drainProvider.sent);
    expect(summary.sent).toBeGreaterThanOrEqual(1);
    expect(drained).toHaveLength(1);
    for (const alternative of drained[0].alternatives) {
      expect(alternative.startsAt).toBeInstanceOf(Date);
    }
  });
});

describe("callTripBlowout — what the message says", () => {
  it("filters each diver's alternatives through trip admission (Diego never sees the Advanced wall)", async () => {
    const { db, shop } = fileCtx;
    const now = nowDate();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Storm-Test Two-Tank",
      startsAt: new Date(now.getTime() + 20 * HOUR),
      endsAt: new Date(now.getTime() + 24 * HOUR),
      capacity: 12,
      plannedDives: 2,
    });
    if (!trip) throw new Error("test trip could not be created");
    // Diego Alvarez is the seed's verified Open Water diver (seed-cert-gates):
    // booking him by his seeded (simulator) email reuses his person row and his cards.
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Diego Alvarez",
        email: "diego.alvarez@mail.example",
      },
    ]);
    if (!party.ok) throw new Error(`Diego could not be booked: ${party.reason}`);
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
      )
      .limit(1);

    const gated = await db
      .select({ id: tripsTable.id, title: tripsTable.title })
      .from(tripsTable)
      .where(and(eq(tripsTable.shopId, shop.id), like(tripsTable.title, "Advanced Drift%")));
    expect(gated).toHaveLength(1);

    const email = fakeEmail();
    const outcome = await callTripBlowout(db, {
      shopId: shop.id,
      tripId: trip.id,
      calledByPersonId: owner.id,
      provider: email.provider,
    });
    expect(outcome).toMatchObject({ ok: true, sent: 1 });
    const [send] = blowoutSends(email.sent);
    expect(send.to).toBe("diego.alvarez@mail.example");
    expect(send.alternatives.length).toBeGreaterThan(0);
    for (const alternative of send.alternatives) {
      expect(alternative.title).not.toBe(gated[0].title);
      expect(alternative.bookingUrl).not.toContain(gated[0].id);
    }
  });

  it("tells a counter-paid diver the shop owes them, and leaves the money where staff can see it", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingIds[0],
      status: "paid",
      amountCents: 15_000,
      currency: "usd",
    });
    const email = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    const [send] = blowoutSends(email.sent);
    // Cash at the counter: there is no card to reverse, so the diver is told
    // plainly that a refund is owed rather than that it has happened.
    expect(send.paymentStory).toBe("refund_owed");
    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers[0].paymentStatus).toBe("paid");
  });

  it("refunds a Stripe-paid seat by itself and says so — the shop canceled, so no window applies", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    await connectStripe(ctx);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingIds[0],
      status: "paid",
      amountCents: 15_000,
      currency: "usd",
      provider: "stripe",
      providerRef: "cs_paid",
    });
    const email = fakeEmail();
    await callTripBlowout(ctx.db, {
      ...callInput(ctx, email.provider),
      checkout: fakeCheckout(),
    });
    const [send] = blowoutSends(email.sent);
    expect(send.paymentStory).toBe("refunded");
    const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers[0].paymentStatus).toBe("refunded");
  });

  // H-20261013-call-off-queues-refunds: whoever may call a departure off, only a refund holder moves money.
  describe("when the caller may not refund (refunds: queue)", () => {
    async function paidByCard(ctx: Ctx, ref: string) {
      await connectStripe(ctx);
      await setBookingPayment(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingIds[0],
        status: "paid",
        amountCents: 15_000,
        currency: "usd",
        provider: "stripe",
        providerRef: ref,
      });
    }

    it("cancels and tells the diver a refund is owed, but sends nothing to Stripe", async () => {
      const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
      await paidByCard(ctx, "cs_queued");
      let refundCalls = 0;
      const checkout = fakeCheckout({
        async refundCheckoutSession() {
          refundCalls += 1;
          return { status: "refunded", refundId: "re_never" };
        },
      });
      const email = fakeEmail();
      const outcome = await callTripBlowout(ctx.db, {
        ...callInput(ctx, email.provider),
        checkout,
        refunds: "queue",
      });
      expect(outcome).toMatchObject({ ok: true, total: 1, sent: 1 });
      expect(refundCalls).toBe(0);
      expect(blowoutSends(email.sent)[0].paymentStory).toBe("refund_owed");
      const record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
      expect(record?.divers[0].paymentStatus).toBe("paid");
      const [trip] = await ctx.db
        .select({ status: tripsTable.status })
        .from(tripsTable)
        .where(eq(tripsTable.id, ctx.trip.id));
      expect(trip.status).toBe("cancelled");
    });

    it("leaves the queued money on the owed list, and a refund holder's release sends it once", async () => {
      const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
      await paidByCard(ctx, "cs_released");
      await callTripBlowout(ctx.db, {
        ...callInput(ctx, fakeEmail().provider),
        checkout: fakeCheckout(),
        refunds: "queue",
      });
      const owed = await listUnfinished(ctx.db, ctx.shop.id, "shop_cancellation_refund");
      expect(owed.map((row) => row.bookingId)).toEqual([ctx.bookingIds[0]]);

      let refundCalls = 0;
      const checkout = fakeCheckout({
        async refundCheckoutSession() {
          refundCalls += 1;
          return { status: "refunded", refundId: "re_released" };
        },
      });
      const first = await refundBookingsForShopCancelledTrip(
        ctx.db,
        { shopId: ctx.shop.id, tripId: ctx.trip.id },
        checkout,
      );
      expect(first.get(ctx.bookingIds[0])).toEqual({ status: "refunded", amountCents: 15_000 });
      const again = await refundBookingsForShopCancelledTrip(
        ctx.db,
        { shopId: ctx.shop.id, tripId: ctx.trip.id },
        checkout,
      );
      expect(again.get(ctx.bookingIds[0])?.status).toBe("already_refunded");
      expect(refundCalls).toBe(1);
      expect(await listUnfinished(ctx.db, ctx.shop.id, "shop_cancellation_refund")).toEqual([]);
    });

    it("still says nothing about money to an unpaid diver", async () => {
      const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
      const email = fakeEmail();
      await callTripBlowout(ctx.db, { ...callInput(ctx, email.provider), refunds: "queue" });
      expect(blowoutSends(email.sent)[0].paymentStory).toBe("none");
    });

    it("applies to every departure of a day call", async () => {
      const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
      await paidByCard(ctx, "cs_day_queue");
      const email = fakeEmail();
      const results = await callDayBlowout(ctx.db, {
        shopId: ctx.shop.id,
        tripIds: [ctx.trip.id],
        calledByPersonId: ctx.ownerId,
        provider: email.provider,
        checkout: fakeCheckout(),
        refunds: "queue",
      });
      expect(results[0]?.outcome.ok).toBe(true);
      expect(blowoutSends(email.sent)[0].paymentStory).toBe("refund_owed");
      expect(
        (await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id))?.divers[0].paymentStatus,
      ).toBe("paid");
    });
  });

  it("says nothing about money to a diver who never paid", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const email = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    expect(blowoutSends(email.sent)[0].paymentStory).toBe("none");
  });

  it("refunds once across a resume, however many times the cascade is worked", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    await connectStripe(ctx);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingIds[0],
      status: "paid",
      amountCents: 15_000,
      currency: "usd",
      provider: "stripe",
      providerRef: "cs_resume",
    });
    let refundCalls = 0;
    const checkout = fakeCheckout({
      async refundCheckoutSession() {
        refundCalls += 1;
        return { status: "refunded", refundId: "re_resume" };
      },
    });
    const email = fakeEmail();
    await callTripBlowout(ctx.db, { ...callInput(ctx, email.provider), checkout });
    await resumeTripBlowout(ctx.db, { ...callInput(ctx, email.provider), checkout });
    expect(refundCalls).toBe(1);
  });

  it("an unrelated upcoming seat does not resolve cancellation recovery", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const email = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, email.provider));

    let record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers[0].rebooked).toBe(false);

    // Ada rebooks herself onto another upcoming departure via the public flow's
    // email-reuse path.
    const alternatives = await upcomingTripsWithCounts(ctx.db, ctx.shop.id, nowDate());
    const target = alternatives.find(
      (candidate) => candidate.id !== ctx.trip.id && candidate.booked < candidate.sellableCapacity,
    );
    if (!target) throw new Error("no rebookable seeded trip");
    const rebook = await createBookingParty(ctx.db, [
      {
        actor: "public",
        shopId: ctx.shop.id,
        tripId: target.id,
        fullName: "Ada Storm",
        email: "ada.storm@example.com",
      },
    ]);
    expect(rebook.ok).toBe(true);

    record = await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id);
    expect(record?.divers[0].rebooked).toBe(false);
  });
});
