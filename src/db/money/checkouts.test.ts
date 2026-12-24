import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { retryBookingConfirmation } from "@/db/messages/notifications";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  integrationEvents,
  tripsWithDeleted,
} from "@/db/schema";
import { setShopPassThroughFee } from "@/db/shop-setup/shops";
import { reseedShopMoneyInCurrency, setShopTaxEnabled } from "@/db/shop-setup/shops.test-support";
import { editTrip, getTripRoster } from "@/db/trips/trips";
import { setShopCurrency } from "@/features/shop-setup/shop-currency";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail, recordingCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  getLatestCheckoutForBooking,
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  retirePendingCheckoutIfRepriced,
  settledPartyPayment,
  startBookingCheckout,
} from "./checkouts";
import {
  checkoutContextFor,
  pricedReefTrip,
  REEF_PRICE_CENTS,
  startInput,
} from "./checkouts.test-support";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`). The last-use race hydrates its
// own, so the racing checkouts are not interleaved savepoints of one
// transaction; so does the table-constraint test, below.
const ctx = fileScopedShopContext();
const checkoutContext = checkoutContextFor(ctx);

describe("startBookingCheckout", () => {
  it("charges a pass-through fee for a zero-priced trip", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await editTrip(db, shop.id, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: 0,
    });
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const seen = recordingCheckout();

    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.amountPerDiverCents).toBe(0);
    expect(outcome.checkout.totalCents).toBe(3_000);
    expect(outcome.checkout.passThroughCents).toBe(3_000);
    expect(seen.requests[0]?.lineItems).toEqual([
      { description: "Park fee", unitAmountCents: 1_500, quantity: 2 },
    ]);
  });

  it("creates one session for a party and snapshots the per-diver price", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.reused).toBe(false);
    expect(outcome.checkout.amountPerDiverCents).toBe(REEF_PRICE_CENTS);
    expect(outcome.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2);
    expect(outcome.checkout.status).toBe("pending");
    expect(outcome.checkout.checkoutUrl).toContain("checkout.stripe.com");

    // Both party members resolve to the same checkout.
    for (const bookingId of bookingIds) {
      const linked = await getLatestCheckoutForBooking(db, shop.id, bookingId);
      expect(linked?.id).toBe(outcome.checkout.id);
    }
  });

  it("charges in the shop's currency and takes its line words from the caller", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(seen.requests[0]?.currency).toBe("eur");
    // Not `Deposit — …`/the bare title composed inside `src/db`: the caller's
    // marker proves the words came from its own bundle (docs ADR
    // 20260731-domain-layer-copy-leaks). This trip has no deposit policy, so
    // it is the full-fare branch.
    expect(seen.requests[0]?.lineItems[0]?.description).toBe(`FULL:${reef.title}`);
    // Snapshotted onto the row that is evidence of what the diver was asked for.
    expect(outcome.checkout.currency).toBe("eur");
  });

  it("waits for completed-session evidence before recording Checkout tax", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopTaxEnabled(db, shop.id, true);

    // Stripe can return a provisional zero before the hosted Checkout has the
    // customer's location. That value must not mask the positive amount on the
    // completed-session webhook.
    const inner = fakeCheckout();
    const provider = fakeCheckout({
      async createCheckoutSession(request) {
        const session = await inner.createCheckoutSession(request);
        return { ...session, taxAmountCents: 0 };
      },
    });
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.taxEnabled).toBe(true);
    expect(outcome.checkout.taxCents).toBeNull();

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: outcome.checkout.stripeSessionId,
      settledTotalCents: REEF_PRICE_CENTS * 2 + 3_600,
      settledTaxCents: 3_600,
    });
    expect(completed?.taxCents).toBe(3_600);
  });

  it("labels a deposit through the caller's deposit branch", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await editTrip(db, shop.id, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: REEF_PRICE_CENTS,
      depositCents: 5_000,
    });
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.isDeposit).toBe(true);
    expect(seen.requests[0]?.lineItems[0]?.description).toBe(`DEPOSIT:${reef.title}`);
  });

  it("adds a per-diver gear line, always in full even under a deposit policy", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await editTrip(db, shop.id, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: REEF_PRICE_CENTS,
      depositCents: 5_000,
    });
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
      },
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.isDeposit).toBe(true);
    // Deposit ($50) x 2 divers, plus the one diver's gear in full ($60) — the
    // deposit tier never discounts gear (docs ADR 20260801-checkout-upsells-rental-gear).
    expect(outcome.checkout.totalCents).toBe(5_000 * 2 + 6_000);
    expect(seen.requests[0]?.lineItems).toHaveLength(2);
    expect(seen.requests[0]?.lineItems[1]).toEqual({
      description: "Rental gear — Pat",
      unitAmountCents: 6_000,
      quantity: 1,
    });

    const [gearBooking, plainBooking] = await Promise.all(
      bookingIds.map((bookingId) => getLatestCheckoutForBooking(db, shop.id, bookingId)),
    );
    expect(gearBooking?.id).toBe(outcome.checkout.id);
    expect(plainBooking?.id).toBe(outcome.checkout.id);

    // The gear subtotal is snapshotted per diver, not just in the checkout total.
    const [gearRow] = await db
      .select({ gearCents: checkoutBookingsOfEitherPurpose.gearCents })
      .from(checkoutBookingsOfEitherPurpose)
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.checkoutId, outcome.checkout.id),
          eq(checkoutBookingsOfEitherPurpose.bookingId, bookingIds[0]),
        ),
      );
    const [noGearRow] = await db
      .select({ gearCents: checkoutBookingsOfEitherPurpose.gearCents })
      .from(checkoutBookingsOfEitherPurpose)
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.checkoutId, outcome.checkout.id),
          eq(checkoutBookingsOfEitherPurpose.bookingId, bookingIds[1]),
        ),
      );
    expect(gearRow?.gearCents).toBe(6_000);
    expect(noGearRow?.gearCents).toBe(0);
  });

  it("drops a gear line for a booking outside the party and a non-positive amount", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          {
            bookingId: "00000000-0000-0000-0000-000000000000",
            description: "Ghost",
            amountCents: 1_000,
          },
          { bookingId: bookingIds[0], description: "Zero", amountCents: 0 },
        ],
      },
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2);
    expect(seen.requests[0]?.lineItems).toHaveLength(1);
  });

  it("never divides a zero-decimal currency by 100", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // ¥18,000 is 18000 minor units, not 1,800,000 — the stored integer is
    // already the currency's minor unit and reaches Stripe untouched
    // (docs ADR 20260731-shop-currency).
    expect(seen.requests[0]?.currency).toBe("jpy");
    expect(seen.requests[0]?.lineItems[0]?.unitAmountCents).toBe(REEF_PRICE_CENTS);
    expect(outcome.checkout.amountPerDiverCents).toBe(REEF_PRICE_CENTS);
    expect(outcome.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2);
  });

  it("fixes the shop's currency once a checkout settled in it", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    const started = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!started.ok) throw new Error("expected ok");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: started.checkout.stripeSessionId });

    expect(await setShopCurrency(db, shop.id, "jpy")).toBe("money-exists");
    const settled = await getLatestCheckoutForBooking(db, shop.id, bookingIds[0]);
    expect(settled?.currency).toBe("eur");
    expect(settled?.amountPerDiverCents).toBe(REEF_PRICE_CENTS);
    // …and the payment the cascade wrote carries the same one.
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.currency).toBe("eur");
  });

  it("refuses without a connected, charges-enabled Stripe account", async () => {
    const { db, shop } = ctx;
    const reef = await pricedReefTrip(db, shop.id);
    const [entry] = await getTripRoster(db, shop.id, reef.id);
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [entry.booking.id]),
      fakeCheckout(),
    );
    expect(outcome).toEqual({ ok: false, reason: "not_connected" });
  });

  it("refuses an unpriced trip rather than charging $0", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await editTrip(db, shop.id, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: null,
    });
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    expect(outcome).toEqual({ ok: false, reason: "unpriced" });
  });

  it("refuses bookings that are not active rows of this shop and trip", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [...bookingIds, crypto.randomUUID()]),
      fakeCheckout(),
    );
    expect(outcome).toEqual({ ok: false, reason: "invalid" });
  });

  // The boundary that actually charges money asks for itself. Until now the
  // only thing standing between a diver and a second full charge was `canPay`
  // on the /ready page — a UI boolean, on a page reached by a capability URL
  // that is shared by design.
  it.each([
    ["paid", "paid"],
    ["a part-refunded seat still holding money", "partly_refunded"],
    ["a comped seat", "waived"],
  ] as const)("refuses to charge %s a second time", async (_label, status) => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: bookingIds[0],
      status,
      currency: "usd",
      amountCents: 12_000,
    });

    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );

    expect(outcome).toEqual({ ok: false, reason: "already_paid" });
  });

  it("degrades to book-now-pay-later when Stripe refuses the session", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout({
        async createCheckoutSession() {
          return { status: "failed" };
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, reason: "checkout_unavailable" });
    // Nothing was recorded: the bookings simply stay unpaid.
    expect(await getLatestCheckoutForBooking(db, shop.id, bookingIds[0])).toBeNull();
  });
});

/**
 * PAY-L2's other hand-back. The confirmation panel's "Finish paying" links a
 * pending session's Stripe URL directly (`src/app/s/[shopSlug]/trips/[id]/page.tsx`),
 * never going through `startBookingCheckout` — so the reuse guard above cannot
 * see it and this is what stands between the diver and a stale figure there.
 */
describe("retirePendingCheckoutIfRepriced", () => {
  async function pending() {
    const context = await checkoutContext();
    const start = await startBookingCheckout(
      context.db,
      startInput(context.shop.id, context.reef.id, context.bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    return { ...context, checkout: start.checkout };
  }

  async function repriceTo(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    shopId: string,
    reef: Awaited<ReturnType<typeof checkoutContext>>["reef"],
    patch: { priceCents?: number | null; depositCents?: number | null },
  ) {
    await editTrip(db, shopId, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: REEF_PRICE_CENTS,
      ...patch,
    });
  }

  it("retires a session the trip has been repriced under", async () => {
    const { db, shop, reef, checkout } = await pending();
    await repriceTo(db, shop.id, reef, { priceCents: 21_000 });
    const result = await retirePendingCheckoutIfRepriced(db, shop.id, checkout);
    expect(result.status).toBe("expired");
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(row?.status).toBe("expired");
  });

  it("retires a session a deposit policy arrived under", async () => {
    const { db, shop, reef, checkout } = await pending();
    await repriceTo(db, shop.id, reef, { depositCents: 5_000 });
    expect((await retirePendingCheckoutIfRepriced(db, shop.id, checkout)).status).toBe("expired");
  });

  it("leaves an unchanged session exactly as it is", async () => {
    const { db, shop, checkout } = await pending();
    expect(await retirePendingCheckoutIfRepriced(db, shop.id, checkout)).toEqual(checkout);
  });

  it("leaves a session alone when the trip became unpriced or unreadable", async () => {
    // Missing data is not a mismatch. An unpriced trip means checkout no longer
    // runs at all; retiring the diver's open session over it would take away a
    // quote they were given without putting anything in its place.
    const { db, shop, reef, checkout } = await pending();
    await repriceTo(db, shop.id, reef, { priceCents: null });
    expect((await retirePendingCheckoutIfRepriced(db, shop.id, checkout)).status).toBe("pending");
    // …and a cross-tenant call finds no trip and changes nothing either.
    expect((await retirePendingCheckoutIfRepriced(db, crypto.randomUUID(), checkout)).status).toBe(
      "pending",
    );
  });

  it("never demotes a checkout that settled between the read and the write", async () => {
    const { db, shop, reef, checkout } = await pending();
    await repriceTo(db, shop.id, reef, { priceCents: 21_000 });
    // The caller is holding the row it read a moment ago; Stripe's completion
    // landed in between. Money that already moved outranks a stale quote.
    await markCheckoutPaidBySessionId(db, { stripeSessionId: checkout.stripeSessionId });
    await retirePendingCheckoutIfRepriced(db, shop.id, checkout);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    expect(row?.status).toBe("completed");
  });
});

describe("deposit checkout", () => {
  const DEPOSIT_CENTS = 5_000;

  /** Set a per-diver deposit on the context's reef trip. */
  async function withDeposit(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    shopId: string,
    reef: Awaited<ReturnType<typeof checkoutContext>>["reef"],
  ) {
    await editTrip(db, shopId, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: REEF_PRICE_CENTS,
      depositCents: DEPOSIT_CENTS,
    });
  }

  it("charges the deposit and settles covered bookings to deposit_paid", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await withDeposit(db, shop.id, reef);

    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.amountPerDiverCents).toBe(DEPOSIT_CENTS);
    expect(start.checkout.isDeposit).toBe(true);
    expect(start.checkout.totalCents).toBe(DEPOSIT_CENTS * 2);

    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    for (const bookingId of bookingIds) {
      const payment = await getBookingPayment(db, shop.id, bookingId);
      expect(payment?.status).toBe("deposit_paid");
      expect(payment?.amountCents).toBe(DEPOSIT_CENTS);
    }
  });
});

/**
 * **Each seat charged for what it is** (ADR 20261007-participant-types): a
 * diver the trip's fare, a snorkeler and a rider their own prices, and never
 * the diver's fare by default.
 */
describe("startBookingCheckout across participant types", () => {
  async function mixedParty(prices: {
    snorkelerPriceCents: number | null;
    riderPriceCents: number | null;
    depositCents?: number | null;
  }) {
    const { db, shop } = ctx;
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    await setShopStripeAccountStatus(db, "acct_test", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const reef = await pricedReefTrip(db, shop.id);
    await db
      .update(tripsWithDeleted)
      .set({
        snorkelerPriceCents: prices.snorkelerPriceCents,
        riderPriceCents: prices.riderPriceCents,
        depositCents: prices.depositCents ?? null,
        capacity: 20,
      })
      .where(eq(tripsWithDeleted.id, reef.id));
    const base = { actor: "staff" as const, shopId: shop.id, tripId: reef.id };
    const party = await createBookingParty(db, [
      { ...base, fullName: "Dee Diver", email: "dee@example.com", participantType: "diver" },
      { ...base, fullName: "Sol Snorkel", email: "sol@example.com", participantType: "snorkeler" },
      { ...base, fullName: "Ray Rider", email: "ray@example.com", participantType: "rider" },
    ]);
    if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
    return { db, shop, reef, bookingIds: party.bookings.map((b) => b.bookingId) };
  }

  const typedInput = (shopId: string, tripId: string, bookingIds: string[]) => ({
    ...startInput(shopId, tripId, bookingIds),
    describeLine: ({
      isDeposit,
      tripTitle,
      participantType,
    }: {
      isDeposit: boolean;
      tripTitle: string;
      participantType?: string;
    }) => `${isDeposit ? "DEPOSIT" : "FULL"}:${tripTitle}:${participantType ?? "diver"}`,
  });

  it("charges each seat its own price, one line per kind of seat, and a free rider nothing", async () => {
    const { db, shop, reef, bookingIds } = await mixedParty({
      snorkelerPriceCents: 4_500,
      riderPriceCents: 0,
    });
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      typedInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.totalCents).toBe(REEF_PRICE_CENTS + 4_500);
    // The stored per-diver figure is still the diver's fare.
    expect(outcome.checkout.amountPerDiverCents).toBe(REEF_PRICE_CENTS);
    expect(seen.requests[0]?.lineItems).toEqual(
      expect.arrayContaining([
        { description: `FULL:${reef.title}:diver`, unitAmountCents: REEF_PRICE_CENTS, quantity: 1 },
        { description: `FULL:${reef.title}:snorkeler`, unitAmountCents: 4_500, quantity: 1 },
      ]),
    );
    expect(seen.requests[0]?.lineItems).toHaveLength(2);

    const seats = await db
      .select()
      .from(checkoutBookingsOfEitherPurpose)
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, outcome.checkout.id));
    const cents = new Map(seats.map((seat) => [seat.bookingId, seat.tripCents]));
    expect(bookingIds.map((id) => cents.get(id))).toEqual([REEF_PRICE_CENTS, 4_500, 0]);
  });

  it("takes the deposit only where it is below that seat's own price", async () => {
    const { db, shop, reef, bookingIds } = await mixedParty({
      snorkelerPriceCents: 4_500,
      riderPriceCents: null,
      depositCents: 5_000,
    });
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      typedInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(seen.requests[0]?.lineItems).toEqual(
      expect.arrayContaining([
        { description: `DEPOSIT:${reef.title}:diver`, unitAmountCents: 5_000, quantity: 1 },
        // A $50 deposit on a $45 snorkel is no deposit: the seat pays in full.
        { description: `FULL:${reef.title}:snorkeler`, unitAmountCents: 4_500, quantity: 1 },
      ]),
    );
    expect(outcome.checkout.totalCents).toBe(9_500);
  });

  it("refuses to open a checkout for seats the departure names no price for", async () => {
    const { db, shop, reef, bookingIds } = await mixedParty({
      snorkelerPriceCents: null,
      riderPriceCents: null,
    });
    const riderOnly = bookingIds.slice(2);
    expect(
      await startBookingCheckout(db, typedInput(shop.id, reef.id, riderOnly), fakeCheckout()),
    ).toEqual({ ok: false, reason: "unpriced" });
  });

  it("retires a pending session once a snorkeler's price moves", async () => {
    const { db, shop, reef, bookingIds } = await mixedParty({
      snorkelerPriceCents: 4_500,
      riderPriceCents: null,
    });
    const outcome = await startBookingCheckout(
      db,
      typedInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!outcome.ok) throw new Error("checkout not started");
    expect((await retirePendingCheckoutIfRepriced(db, shop.id, outcome.checkout)).status).toBe(
      "pending",
    );
    await db
      .update(tripsWithDeleted)
      .set({ snorkelerPriceCents: 5_500 })
      .where(eq(tripsWithDeleted.id, reef.id));
    expect((await retirePendingCheckoutIfRepriced(db, shop.id, outcome.checkout)).status).toBe(
      "expired",
    );
  });
});

/**
 * The lead who paid for the whole party reads, on the
 * confirmation, what Stripe settled for it, not one seat's price. Display
 * only: the figure is Stripe's own `amount_total`, never one DiveDay derives.
 */
describe("settledPartyPayment", () => {
  it("gives the lead what the party's completed checkout settled, for every seat it covered", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const started = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!started.ok) throw new Error("expected ok");
    const [lead, member] = bookingIds;
    expect(await settledPartyPayment(db, shop.id, lead)).toBeNull();

    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: started.checkout.stripeSessionId,
      settledTotalCents: 31_590,
    });
    expect(await settledPartyPayment(db, shop.id, lead)).toEqual({
      checkoutId: started.checkout.id,
      amountCents: 31_590,
      currency: started.checkout.currency,
      seats: 2,
    });
    // A party member's own confirmation is about their seat, not the party's bill.
    expect(await settledPartyPayment(db, shop.id, member)).toBeNull();

    const email = fakeEmail();
    await retryBookingConfirmation(db, shop.id, lead, email.provider);
    const [sent] = email.sent;
    if (sent?.kind !== "booking_confirmation") throw new Error("no confirmation");
    expect(sent.partyPaid).toEqual({ amountCents: 31_590, currency: "usd", seats: 2 });
  });

  it("states nothing once a seat it covered is cancelled, or anything was refunded", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const started = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!started.ok) throw new Error("expected ok");
    const [lead, member] = bookingIds;
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: started.checkout.stripeSessionId,
      settledTotalCents: 31_590,
    });

    await db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: 15_795 })
      .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));
    expect(await settledPartyPayment(db, shop.id, lead)).toBeNull();

    await db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: 0 })
      .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, member));
    expect(await settledPartyPayment(db, shop.id, lead)).toBeNull();
  });

  it("states nothing when Stripe reported no settled total", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const started = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!started.ok) throw new Error("expected ok");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: started.checkout.stripeSessionId });
    expect(await settledPartyPayment(db, shop.id, bookingIds[0])).toBeNull();
  });
});

describe("a completed checkout reaches the shop's books (batch 6 item 9)", () => {
  it("queues one sale per checkout, naming the party lead, once however often Stripe says so", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!outcome.ok) throw new Error("expected ok");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: outcome.checkout.stripeSessionId });
    await markCheckoutPaidBySessionId(db, { stripeSessionId: outcome.checkout.stripeSessionId });

    const events = await db
      .select()
      .from(integrationEvents)
      .where(
        and(
          eq(integrationEvents.shopId, shop.id),
          eq(integrationEvents.entityId, outcome.checkout.id),
        ),
      );
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({ eventType: "order.paid", entityType: "checkout" });
    const [lead] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingIds[0] ?? ""));
    expect(event?.payload).toMatchObject({
      source: "checkout",
      orderId: outcome.checkout.id,
      customer: { id: lead?.personId },
      totalCents: REEF_PRICE_CENTS * 2,
      lineItems: [expect.objectContaining({ kind: "fare", unitAmountCents: REEF_PRICE_CENTS * 2 })],
    });
  });

  it("sends nothing for a checkout that never completed", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const outcome = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!outcome.ok) throw new Error("expected ok");
    await markCheckoutExpiredBySessionId(db, outcome.checkout.stripeSessionId);
    const events = await db
      .select()
      .from(integrationEvents)
      .where(eq(integrationEvents.entityId, outcome.checkout.id));
    expect(events).toEqual([]);
  });
});
