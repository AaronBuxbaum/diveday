import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  stripeRefundFailures,
} from "@/db/schema";
import {
  markOwedCancellationReturned,
  refundOwedCancellationByCard,
} from "@/features/money/owed-cancellation-refunds";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakePromotions } from "@/test/fakes";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { record } from "@/test/narrow";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { insertBooking } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import {
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "./checkouts";
import { openCheckoutPage } from "./checkouts/open";
import {
  divesSpent,
  FARE,
  failureOf,
  givePackage,
  moneyShop,
  owedSeat,
  paidSeat,
  paymentOf,
  seat,
  stripe,
} from "./money-races.test-support";
import { startPaymentOperation } from "./payment-operations";
import { reserveDiscountUse } from "./promo-caps";
import { recordStripeChargeRefund, refundBookingOnShopCancellation } from "./refunds";
import { createShopPromoCode } from "./shop-promos";
import { startTipCheckout } from "./tips";

function succeeded() {
  const seen = new Set<string>();
  return { seen, note: (name: string, ok: boolean) => ok && seen.add(name) };
}

const pay = (world: { bookingId: string }, db: AppDb, shopId: string, tripId: string) => ({
  db,
  input: {
    shopId,
    tripId,
    bookingIds: [world.bookingId],
    customerEmail: "ana@example.com",
    successUrl: "https://shop.example/ok",
    cancelUrl: "https://shop.example/no",
    describeLine: () => "Reef",
  },
});

describePostgres("money under every interleaving", () => {
  it("never holds more uses of a capped code than it has", async () => {
    const pg = await postgresTestDb();
    const world = async (db: AppDb) => {
      const shop = await moneyShop(db);
      const trip = await shop.trip("Reef");
      const code = await createShopPromoCode(
        db,
        {
          shopId: shop.shopId,
          code: "FIRST1",
          discountPercent: 10,
          scope: "all",
          maxRedemptions: 1,
        },
        fakePromotions({
          createShopPromotion: async () => ({
            status: "created",
            stripeCouponId: `coupon_${randomBytes(4).toString("hex")}`,
            stripePromotionCodeId: `promo_${randomBytes(4).toString("hex")}`,
          }),
        }),
      );
      if (!code.ok) throw new Error(code.reason);
      const first = await startPaymentOperation(db, {
        shopId: shop.shopId,
        kind: "checkout_session",
      });
      const second = await startPaymentOperation(db, {
        shopId: shop.shopId,
        kind: "checkout_session",
      });
      const ref = {
        shopId: shop.shopId,
        source: "shop" as const,
        promoId: code.promo.id,
        now: nowDate(),
      };
      await reserveDiscountUse(db, { ...ref, intentId: first.id });
      const person = await shop.diver("ana");
      const booking = await insertBooking(db, {
        shopId: shop.shopId,
        tripId: trip.id,
        personId: person.id,
      });
      return {
        ...shop,
        tripId: trip.id,
        bookingId: booking.id,
        ref,
        first: first.id,
        second: second.id,
      };
    };
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: world,
      paused: (db, w) => reserveDiscountUse(db, { ...w.ref, intentId: w.second }),
      meanwhile: [
        (db, w) =>
          openCheckoutPage(db, stripe().provider, {
            intentId: w.first,
            session: {
              stripeAccountId: w.account,
              currency: "usd",
              lineItems: [{ description: "Reef", unitAmountCents: 9000, quantity: 1 }],
              customerEmail: "ana@example.com",
              successUrl: "https://shop.example/ok",
              cancelUrl: "https://shop.example/no",
              expiresAt: new Date(nowMs() + HOUR_MS),
              taxEnabled: false,
              taxInclusive: false,
            },
            quote: {
              shopId: w.shopId,
              tripId: w.tripId,
              amountPerDiverCents: FARE,
              totalCents: 9000,
              passThroughCents: 0,
              isDeposit: false,
              dealId: w.ref.promoId,
              promoCode: "FIRST1",
              appliedDiscountPercent: 10,
              appliedDiscountCents: null,
              discountOffCents: 1000,
            },
            seats: [{ bookingId: w.bookingId, tripCents: 9000, gearCents: 0, passThroughCents: 0 }],
          }),
      ],
      check: async (_db, _w, { paused }) => {
        ran.note("second", typeof paused === "string");
        return paused === "used_up" ? null : `the last use went twice: ${String(paused)}`;
      },
    });
    expect(walk.broken).toEqual([]);
  });

  it("opens no second card page for a seat the first page just paid", async () => {
    const pg = await postgresTestDb();
    const ran = succeeded();
    const world = async (db: AppDb) => {
      const w = await seat(db);
      const first = await startBookingCheckout(
        db,
        pay(w, db, w.shopId, w.tripId).input,
        stripe().provider,
      );
      if (!first.ok) throw new Error(first.reason);
      return { ...w, sessionId: first.checkout.stripeSessionId };
    };
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: world,
      paused: (db, w) =>
        startBookingCheckout(db, pay(w, db, w.shopId, w.tripId).input, stripe().provider),
      meanwhile: [
        (db, w) =>
          markCheckoutPaidBySessionId(db, {
            stripeSessionId: w.sessionId,
            settledTotalCents: FARE,
          }),
      ],
      check: async (db, w) => {
        const pages = await db
          .select({ status: checkoutsOfEitherPurpose.status })
          .from(checkoutsOfEitherPurpose)
          .where(eq(checkoutsOfEitherPurpose.shopId, w.shopId));
        const paid = (await paymentOf(db, w.bookingId))?.status === "paid";
        ran.note("webhook", paid);
        const open = pages.filter((page) => page.status === "pending").length;
        return paid && open > 0 ? "a paid seat was handed another page to pay" : null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...ran.seen]).toEqual(["webhook"]);
  });

  it("opens no second balance page for a balance the first page just paid", async () => {
    const pg = await postgresTestDb();
    const balance = (db: AppDb, w: { shopId: string; bookingId: string }) =>
      startBalanceCheckout(
        db,
        {
          shopId: w.shopId,
          bookingId: w.bookingId,
          customerEmail: "ana@example.com",
          successUrl: "https://shop.example/ok",
          cancelUrl: "https://shop.example/no",
          describeLine: () => "Rest",
        },
        stripe().provider,
      );
    const world = async (db: AppDb) => {
      const w = await seat(db);
      const sessionId = `cs_${randomBytes(6).toString("hex")}`;
      const deposit = await openSeatCheckout(db, {
        shopId: w.shopId,
        tripId: w.tripId,
        bookingIds: [w.bookingId],
        cents: 3000,
        isDeposit: true,
        accountId: w.account,
        sessionId,
        paymentIntentId: `pi_${sessionId}`,
      });
      await markCheckoutPaidBySessionId(db, {
        stripeSessionId: deposit.stripeSessionId,
        settledTotalCents: 3000,
      });
      const first = await balance(db, w);
      if (!first.ok) throw new Error(first.reason);
      return { ...w, balanceSession: first.checkout.stripeSessionId };
    };
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: world,
      paused: balance,
      meanwhile: [
        (db, w) =>
          markCheckoutPaidBySessionId(db, {
            stripeSessionId: w.balanceSession,
            settledTotalCents: 7000,
          }),
      ],
      check: async (db, w) => {
        const pages = await db
          .select({ status: checkoutsOfEitherPurpose.status })
          .from(checkoutsOfEitherPurpose)
          .where(eq(checkoutsOfEitherPurpose.shopId, w.shopId));
        const paid = (await paymentOf(db, w.bookingId))?.status === "paid";
        ran.note("webhook", paid);
        const open = pages.filter((page) => page.status === "pending").length;
        return paid && open > 0 ? "a paid balance was handed another page to pay" : null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...ran.seen]).toEqual(["webhook"]);
  });

  it("spends every prepaid dive two bookings at once are owed", async () => {
    const pg = await postgresTestDb();
    const world = async (db: AppDb) => {
      const shop = await moneyShop(db);
      const reef = await shop.trip("Reef", { plannedDives: 2 });
      const wreck = await shop.trip("Wreck", { plannedDives: 2 });
      const person = await shop.diver("ana");
      await givePackage(db, shop, person.id, 6);
      return { ...shop, personId: person.id, trips: [reef.id, wreck.id] as const };
    };
    const book = (at: 0 | 1) => (db: AppDb, w: Awaited<ReturnType<typeof world>>) =>
      createBooking(db, {
        actor: "staff",
        shopId: w.shopId,
        tripId: w.trips[at],
        personId: w.personId,
      });
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: world,
      paused: book(0),
      meanwhile: [book(1)],
      check: async (db, w) => {
        const seats = await db
          .select({ id: bookings.id })
          .from(bookings)
          .where(eq(bookings.shopId, w.shopId));
        ran.note("both", seats.length === 2);
        const spent = await divesSpent(
          db,
          w.shopId,
          seats.map((s) => s.id),
        );
        return spent.every((n) => n === 2) ? null : `dives spent per seat: ${spent.join(",")}`;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...ran.seen]).toEqual(["both"]);
  });

  it.each([
    ["the card takes it", "refunds"],
    ["the card refuses", "refuses"],
  ] as const)(
    "never loses held money between a card refund and cash by hand: %s",
    async (_n, to) => {
      const pg = await postgresTestDb();
      const ran = succeeded();
      const walk = await interruptAtEveryStatement(pg, {
        makeWorld: async (db) => ({ ...(await owedSeat(db)), card: stripe(to) }),
        paused: (db, w) => refundOwedCancellationByCard(db, w, w.card.provider),
        meanwhile: [
          (db, w) =>
            markOwedCancellationReturned(db, { ...w, personId: w.staffId, note: "Handed back" }),
        ],
        check: async (db, w, { paused, meanwhile }) => {
          const card = record(paused).status === "refunded";
          const cash = meanwhile[0] === "returned";
          ran.note("card", card);
          ran.note("cash", cash);
          const [booking] = await db
            .select({ owed: bookings.cancellationRefundOwedAt })
            .from(bookings)
            .where(eq(bookings.id, w.bookingId));
          const status = (await paymentOf(db, w.bookingId))?.status;
          if (card && cash) return "returned twice: to the card and by hand";
          if (status === "paid" && !booking?.owed) return "held money left the owed list";
          if (cash && status !== "refunded")
            return "cash recorded as returned but the seat holds it";
          return null;
        },
      });
      expect(walk.broken).toEqual([]);
      expect([...ran.seen].sort()).toEqual(to === "refunds" ? ["card", "cash"] : ["cash"]);
    },
  );

  it("keeps a seat owed when the card refund of it fails as it finishes", async () => {
    const pg = await postgresTestDb();
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: async (db) => ({ ...(await owedSeat(db)), card: stripe() }),
      paused: (db, w) => refundOwedCancellationByCard(db, w, w.card.provider),
      meanwhile: [
        async (db, w) =>
          w.card.asked.length === 0
            ? { status: "not asked yet" }
            : recordStripeRefundFailure(db, failureOf(w, w.card.refundId)),
      ],
      check: async (db, w, { meanwhile }) => {
        if (record(meanwhile[0]).status === "deferred")
          await recordStripeRefundFailure(db, failureOf(w, w.card.refundId));
        const [booking] = await db
          .select({ owed: bookings.cancellationRefundOwedAt })
          .from(bookings)
          .where(eq(bookings.id, w.bookingId));
        const status = (await paymentOf(db, w.bookingId))?.status;
        ran.note("failure", status === "paid");
        return status === "paid" && !booking?.owed ? "held money left the owed list" : null;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...ran.seen]).toEqual(["failure"]);
  });

  it("sends one refund of a seat for two taps", async () => {
    const pg = await postgresTestDb();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: async (db) => ({ ...(await paidSeat(db)), card: stripe() }),
      paused: (db, w) => refundBookingOnShopCancellation(db, w, w.card.provider),
      meanwhile: [(db, w) => refundBookingOnShopCancellation(db, w, w.card.provider)],
      check: async (_db, w) =>
        w.card.asked.length === 1 ? null : `the card was asked ${w.card.asked.length} times`,
    });
    expect(walk.broken).toEqual([]);
  });

  it.each([
    ["its echo", "echo"],
    ["its own failure", "failure"],
  ] as const)("keeps a seat's books right when %s overtakes the refund", async (_n, event) => {
    const pg = await postgresTestDb();
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: async (db) => ({ ...(await paidSeat(db)), card: stripe() }),
      paused: (db, w) => refundBookingOnShopCancellation(db, w, w.card.provider),
      meanwhile: [
        async (db, w) => {
          if (w.card.asked.length === 0) return { status: "not asked yet" };
          if (event === "echo")
            return recordStripeChargeRefund(db, {
              stripeAccountId: w.account,
              paymentIntentId: w.paymentIntentId,
              chargeId: "ch_race",
              amountRefundedCents: FARE,
              occurredAt: nowDate(),
            });
          return recordStripeRefundFailure(db, failureOf(w, w.card.refundId));
        },
      ],
      check: async (db, w, { meanwhile }) => {
        if (record(meanwhile[0]).status === "deferred")
          await recordStripeRefundFailure(db, failureOf(w, w.card.refundId));
        const [checkout] = await db
          .select({ refunded: checkoutsOfEitherPurpose.refundedCents })
          .from(checkoutsOfEitherPurpose)
          .where(eq(checkoutsOfEitherPurpose.id, w.checkoutId));
        const status = (await paymentOf(db, w.bookingId))?.status;
        const failures = await db
          .select({ id: stripeRefundFailures.id })
          .from(stripeRefundFailures)
          .where(eq(stripeRefundFailures.shopId, w.shopId));
        const failed = failures.length > 0;
        ran.note("event", event === "echo" || failed);
        const want = failed
          ? { status: "paid", refunded: 0 }
          : { status: "refunded", refunded: FARE };
        return status === want.status && checkout?.refunded === want.refunded
          ? null
          : `seat ${status}, checkout refunded ${checkout?.refunded}, failed ${failed}`;
      },
    });
    expect(walk.broken).toEqual([]);
    expect([...ran.seen]).toEqual(["event"]);
  });

  it("opens one tip page for two taps", async () => {
    const pg = await postgresTestDb();
    const tip = (db: AppDb, w: { shopId: string; bookingId: string }) =>
      startTipCheckout(
        db,
        {
          shopId: w.shopId,
          bookingId: w.bookingId,
          amountCents: 1000,
          successUrl: "https://shop.example/ok",
          cancelUrl: "https://shop.example/no",
          lineDescription: "Tip",
        },
        stripe().provider,
      );
    const ran = succeeded();
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: (db) => seat(db),
      paused: tip,
      meanwhile: [tip],
      check: async (db, w) => {
        const pages = await db
          .select({ id: checkoutsOfEitherPurpose.id })
          .from(checkoutsOfEitherPurpose)
          .innerJoin(
            checkoutBookingsOfEitherPurpose,
            eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutsOfEitherPurpose.id),
          )
          .where(and(eq(checkoutBookingsOfEitherPurpose.bookingId, w.bookingId)));
        ran.note("tip", pages.length > 0);
        return pages.length === 1 ? null : `${pages.length} tip pages`;
      },
    });
    expect(walk.broken).toEqual([]);
  });
});
