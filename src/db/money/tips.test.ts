import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  integrationEvents,
  paymentOperationIntents,
} from "@/db/schema";
import { reseedShopMoneyInCurrency, setShopFeature } from "@/db/shop-setup/shops.test-support";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { setShopCurrency } from "@/features/shop-setup/shop-currency";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeCheckout, recordingCheckout } from "@/test/fakes";
import { otherShop } from "@/test/other-shop";
import {
  getLatestCheckoutForBooking,
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  recordCheckoutStripeCustomer,
  refreshCheckoutFromStripe,
} from "./checkouts";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";
import {
  getLatestTipForBooking,
  getTipCurrencyForBooking,
  startTipCheckout,
  tipBoundsCents,
} from "./tips";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function tipContext({ fresh = false }: { fresh?: boolean } = {}) {
  // `fresh`: a database of its own, for the test that orders two tips by when
  // they started — `created_at` is Postgres's transaction time, and inside the
  // file's one transaction both would carry the same instant.
  const { db, shop } = fresh ? await seededShopContext() : ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Tip Diver",
      email: "tip-diver@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  return { db, shop, bookingId: party.bookings[0].bookingId };
}

/** Every tip checkout on one booking, oldest first. */
async function tipRowsFor(db: DbExecutor, bookingId: string) {
  const rows = await db
    .select({ tip: checkoutsOfEitherPurpose })
    .from(checkoutsOfEitherPurpose)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutsOfEitherPurpose.id),
    )
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
        eq(checkoutsOfEitherPurpose.purpose, "tip"),
      ),
    )
    .orderBy(asc(checkoutsOfEitherPurpose.createdAt));
  return rows.map((row) => row.tip);
}

function tipInput(bookingId: string, amountCents = 1000, shopId = ctx.shop.id) {
  return {
    shopId,
    bookingId,
    amountCents,
    successUrl: "https://diveday.example/recap/tok?tip=paid",
    cancelUrl: "https://diveday.example/recap/tok?tip=cancelled",
    // The real caller composes this from `checkoutLine.tip`; the marker makes
    // it obvious in an assertion that the words came from the caller, not from
    // `src/db` (docs ADR 20260731-domain-layer-copy-leaks).
    lineDescription: "CALLER_TIP_LABEL",
  };
}

describe("startTipCheckout", () => {
  it("creates a pending tip and hands back the hosted checkout URL", async () => {
    const { db, shop, bookingId } = await tipContext();
    const outcome = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com/);

    const tip = await getLatestTipForBooking(db, shop.id, bookingId);
    expect(tip?.status).toBe("pending");
    expect(tip?.totalCents).toBe(1000);

    const wrongShopId = "00000000-0000-0000-0000-000000000000";
    expect(await getLatestTipForBooking(db, wrongShopId, bookingId)).toBeNull(); // tenant isolation holds
  });

  it("starts nothing for a booking asked for as another shop", async () => {
    const { db, bookingId } = await tipContext();
    const elsewhere = await otherShop(db);
    expect(
      await startTipCheckout(db, tipInput(bookingId, 1000, elsewhere.shop.id), fakeCheckout()),
    ).toEqual({ ok: false, reason: "invalid_booking" });
    expect(await tipRowsFor(db, bookingId)).toEqual([]);
  });

  it("refuses while the shop has tips switched off", async () => {
    const { db, shop, bookingId } = await tipContext();
    await setShopFeature(db, shop.id, "tips", false);
    expect(await startTipCheckout(db, tipInput(bookingId), fakeCheckout())).toEqual({
      ok: false,
      reason: "tips_off",
    });
    expect(await getLatestTipForBooking(db, shop.id, bookingId)).toBeNull();
  });

  it("refuses an amount outside the bounds", async () => {
    const { db, bookingId } = await tipContext();
    const { minCents, maxCents } = tipBoundsCents("usd");
    const tooLow = await startTipCheckout(db, tipInput(bookingId, minCents - 1), fakeCheckout());
    expect(tooLow).toEqual({ ok: false, reason: "invalid_amount" });
    const tooHigh = await startTipCheckout(db, tipInput(bookingId, maxCents + 1), fakeCheckout());
    expect(tooHigh).toEqual({ ok: false, reason: "invalid_amount" });
    // A fractional minor unit is not a chargeable amount in any currency.
    const fractional = await startTipCheckout(db, tipInput(bookingId, 1000.5), fakeCheckout());
    expect(fractional).toEqual({ ok: false, reason: "invalid_amount" });
  });

  it("refuses when the shop has no connected, charges-enabled Stripe account", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
    if (!reef) throw new Error("demo reef trip missing");
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: reef.id,
        fullName: "No Stripe Diver",
        email: "no-stripe@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const outcome = await startTipCheckout(
      db,
      tipInput(party.bookings[0].bookingId),
      fakeCheckout(),
    );
    expect(outcome).toEqual({ ok: false, reason: "not_connected" });
  });

  it("refuses a booking that isn't real or belongs to no one", async () => {
    const { db } = await tipContext();
    const outcome = await startTipCheckout(
      db,
      tipInput("00000000-0000-0000-0000-000000000000"),
      fakeCheckout(),
    );
    expect(outcome).toEqual({ ok: false, reason: "invalid_booking" });
  });

  it("refuses a tip for a no-show — no crew took them out (Codex finding)", async () => {
    const { db, bookingId } = await tipContext();
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    const outcome = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    expect(outcome).toEqual({ ok: false, reason: "invalid_booking" });
  });

  it("charges in the shop's own currency, not the connected account's and not a hardcoded usd", async () => {
    const { db, shop, bookingId } = await tipContext();
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    // Stripe reports something else for the connected account. That stays
    // advisory (`stripeCurrencyMismatch` surfaces it in settings) and must
    // never override what the shop declared.
    await setShopStripeAccountStatus(db, "acct_test", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      defaultCurrency: "usd",
    });
    const seen = recordingCheckout();

    const outcome = await startTipCheckout(db, tipInput(bookingId), seen.provider);
    expect(outcome.ok).toBe(true);
    expect(seen.requests.map((r) => r.currency)).toEqual(["eur"]);

    const tip = await getLatestTipForBooking(db, shop.id, bookingId);
    expect(tip?.currency).toBe("eur");
  });

  it("never divides a zero-decimal currency by 100, and bounds it by value", async () => {
    const { db, shop, bookingId } = await tipContext();
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    expect(await getTipCurrencyForBooking(db, { shopId: shop.id, bookingId })).toBe("jpy");
    expect(
      await getTipCurrencyForBooking(db, { shopId: (await otherShop(db)).shop.id, bookingId }),
    ).toBeNull();

    // ¥1,000 is 1000 minor units, not 100,000 — the divisor comes from the
    // currency, and JPY's minor unit *is* the yen (docs ADR 20260731-shop-currency).
    const seen = recordingCheckout();
    const outcome = await startTipCheckout(db, tipInput(bookingId, 1000), seen.provider);
    expect(outcome.ok).toBe(true);
    expect(seen.requests[0]?.currency).toBe("jpy");
    expect(seen.requests[0]?.lineItems[0]?.unitAmountCents).toBe(1000);
    expect((await getLatestTipForBooking(db, shop.id, bookingId))?.totalCents).toBe(1000);

    // The bound means roughly the same amount of money, not the same integer:
    // ¥1,000 sits well inside a yen-denominated range, where the old flat
    // 100–50,000 minor-unit bound would have capped a tip at about $3.
    const { minCents, maxCents } = tipBoundsCents("jpy");
    expect(minCents).toBeLessThan(1000);
    expect(maxCents).toBeGreaterThan(50_000);
    // …and nothing about that range is a multiple of a hundred cents.
    expect(Number.isInteger(minCents)).toBe(true);
    expect(Number.isInteger(maxCents)).toBe(true);
  });

  it("fixes the shop's currency once a tip settled in it", async () => {
    const { db, shop, bookingId } = await tipContext();
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    const started = await startTipCheckout(db, tipInput(bookingId, 2000), fakeCheckout());
    expect(started.ok).toBe(true);
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId });

    expect(await setShopCurrency(db, shop.id, "jpy")).toBe("money-exists");
    const settled = await getLatestTipForBooking(db, shop.id, bookingId);
    expect(settled?.currency).toBe("eur");
    expect(settled?.totalCents).toBe(2000);
  });

  it("reuses a still-open pending tip instead of minting a second Stripe session", async () => {
    const { db, bookingId } = await tipContext();
    const provider = fakeCheckout();
    const first = await startTipCheckout(db, tipInput(bookingId), provider);
    if (!first.ok) throw new Error("expected ok");

    const second = await startTipCheckout(db, tipInput(bookingId, 2000), provider);
    expect(second).toEqual(first); // same session handed back, no second one created

    const rows = await tipRowsFor(db, bookingId);
    expect(rows).toHaveLength(1); // never two pending sessions for one booking
  });

  it("does not reuse a tip that already expired", async () => {
    const { db, bookingId } = await tipContext();
    const provider = fakeCheckout();
    const first = await startTipCheckout(db, tipInput(bookingId), provider);
    if (!first.ok) throw new Error("expected ok");
    const [firstRow] = await tipRowsFor(db, bookingId);
    if (!firstRow) throw new Error("first tip row missing");
    await markCheckoutExpiredBySessionId(db, firstRow.stripeSessionId);

    const second = await startTipCheckout(db, tipInput(bookingId, 2000), provider);
    expect(second).not.toEqual(first);
    const rows = await tipRowsFor(db, bookingId);
    expect(rows).toHaveLength(2);
  });
});

describe("startTipCheckout around the Stripe call", () => {
  it("lets the diver try again at once when the Stripe call throws", async () => {
    const { db, bookingId } = await tipContext();
    const throwing = fakeCheckout({
      async createCheckoutSession() {
        throw new Error("network reset");
      },
    });
    await expect(startTipCheckout(db, tipInput(bookingId), throwing)).rejects.toThrow();

    const intents = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.bookingId, bookingId));
    expect(intents).toHaveLength(1);
    expect(intents[0]?.status).toBe("failed");
    const retried = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    expect(retried.ok).toBe(true);
  });

  it("refuses a second start while the first is still at Stripe", async () => {
    const { db, bookingId } = await tipContext();
    const stripe = recordingCheckout();
    let second: Awaited<ReturnType<typeof startTipCheckout>> | undefined;
    const reentrant = fakeCheckout({
      async createCheckoutSession(request) {
        second = await startTipCheckout(db, tipInput(bookingId), stripe.provider);
        return fakeCheckout().createCheckoutSession(request);
      },
    });
    const first = await startTipCheckout(db, tipInput(bookingId), reentrant);
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: "checkout_unavailable" });
    expect(stripe.requests).toHaveLength(0);
    expect(await tipRowsFor(db, bookingId)).toHaveLength(1);
  });

  it("starts afresh once an attempt whose run died has gone stale", async () => {
    const { db, bookingId } = await tipContext();
    const throwing = fakeCheckout({
      async createCheckoutSession() {
        throw new Error("network reset");
      },
    });
    await expect(startTipCheckout(db, tipInput(bookingId), throwing)).rejects.toThrow();
    await db
      .update(paymentOperationIntents)
      .set({ status: "started" })
      .where(eq(paymentOperationIntents.bookingId, bookingId));
    expect(await startTipCheckout(db, tipInput(bookingId), fakeCheckout())).toEqual({
      ok: false,
      reason: "checkout_unavailable",
    });
    await advanceClock(PAYMENT_CLAIM_STALE_AFTER_MS + 1);

    const retried = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    expect(retried.ok).toBe(true);
  });
});

describe("getLatestTipForBooking", () => {
  it("returns the most recently started tip, not the first one", async () => {
    const { db, shop, bookingId } = await tipContext({ fresh: true });
    const provider = fakeCheckout();
    const first = await startTipCheckout(db, tipInput(bookingId, 500, shop.id), provider);
    if (!first.ok) throw new Error("expected ok");
    // A still-pending tip is reused, not duplicated (the concurrent-double-
    // charge fix) — expire the first attempt so the second is a genuinely
    // new one, to exercise "most recent" across two real rows.
    const [firstRow] = await tipRowsFor(db, bookingId);
    if (!firstRow) throw new Error("first tip row missing");
    await markCheckoutExpiredBySessionId(db, firstRow.stripeSessionId);
    advanceClock();
    const second = await startTipCheckout(db, tipInput(bookingId, 1500, shop.id), provider);
    if (!second.ok) throw new Error("expected ok");

    const latest = await getLatestTipForBooking(db, shop.id, bookingId);
    expect(latest?.totalCents).toBe(1500);
    expect(latest?.checkoutUrl).toBe(second.checkoutUrl);
  });
});

describe("a tip's checkout lifecycle", () => {
  it("settles a tip without touching the seat it was left on (issue #2718)", async () => {
    const { db, shop, bookingId } = await tipContext();
    const before = await getBookingPayment(db, shop.id, bookingId);
    const started = await startTipCheckout(db, tipInput(bookingId, 1500), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");
    expect(row).toMatchObject({ purpose: "tip", isDeposit: false, totalCents: 1500 });

    // The seat's payment panel never reads a tip as its checkout.
    expect((await getLatestCheckoutForBooking(db, shop.id, bookingId))?.id).not.toBe(row.id);

    const settlement = { firstCompletion: false };
    const paid = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: row.stripeSessionId,
      expectedAccountId: "acct_test",
      settledTotalCents: 1500,
      settledTaxCents: null,
      outcome: settlement,
    });
    expect(paid?.status).toBe("completed");
    expect(paid?.settledTotalCents).toBe(1500);
    // No party receipt for a tip, and the seat's payment is exactly as it was.
    expect(settlement.firstCompletion).toBe(false);
    expect(await getBookingPayment(db, shop.id, bookingId)).toEqual(before);
  });

  it("never records more than the diver chose, whatever Stripe reports", async () => {
    const { db, bookingId } = await tipContext();
    await startTipCheckout(db, tipInput(bookingId, 1000), fakeCheckout());
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");
    const paid = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: row.stripeSessionId,
      settledTotalCents: 999_999,
    });
    expect(paid?.settledTotalCents).toBe(1000);
  });

  it("marks a tip paid from Stripe evidence, idempotently", async () => {
    const { db, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");

    const paid = await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId });
    expect(paid?.status).toBe("completed");
    expect(paid?.completedAt).not.toBeNull();

    // Re-running must not throw or move completedAt.
    const again = await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId });
    expect(again?.completedAt?.getTime()).toBe(paid?.completedAt?.getTime());
  });

  it("puts a paid tip on the shop's books as income on its own line, once", async () => {
    const { db, shop, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId, 1500), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId });
    await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId });

    const events = await db
      .select()
      .from(integrationEvents)
      .where(eq(integrationEvents.entityId, row.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      shopId: shop.id,
      eventType: "order.paid",
      entityType: "tip",
      idempotencyKey: `tip:${row.id}:paid`,
    });
    expect(events[0]?.payload).toMatchObject({
      source: "tip",
      totalCents: 1500,
      lineItems: [expect.objectContaining({ kind: "tip", unitAmountCents: 1500 })],
    });
  });

  it("expires a pending tip and leaves a paid one alone", async () => {
    const { db, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");

    const expired = await markCheckoutExpiredBySessionId(db, row.stripeSessionId);
    expect(expired?.status).toBe("expired");

    await markCheckoutPaidBySessionId(db, { stripeSessionId: row.stripeSessionId }); // resurrect for the next assertion path
    const noOp = await markCheckoutExpiredBySessionId(db, row.stripeSessionId);
    expect(noOp).toBeNull(); // already-paid tip is never downgraded to expired
  });

  it("returns null for an unknown session id", async () => {
    const { db } = await tipContext();
    expect(await markCheckoutPaidBySessionId(db, { stripeSessionId: "cs_unknown" })).toBeNull();
    expect(await markCheckoutExpiredBySessionId(db, "cs_unknown")).toBeNull();
  });

  // Defense-in-depth (security review finding): a webhook event whose
  // top-level `account` disagrees with the tip's own connected account is
  // refused even though the session id alone already matched a row.
  it("refuses to mark a tip paid or expired when the expected account doesn't match", async () => {
    const { db, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");

    expect(
      await markCheckoutPaidBySessionId(db, {
        stripeSessionId: row.stripeSessionId,
        expectedAccountId: "acct_evil",
      }),
    ).toBeNull();
    expect(await markCheckoutExpiredBySessionId(db, row.stripeSessionId, "acct_evil")).toBeNull();

    const untouched = await getLatestTipForBooking(db, row.shopId, bookingId);
    expect(untouched?.status).toBe("pending");

    // The real account still works.
    expect(
      (
        await markCheckoutPaidBySessionId(db, {
          stripeSessionId: row.stripeSessionId,
          expectedAccountId: "acct_test",
        })
      )?.status,
    ).toBe("completed");
  });
});

// Nothing local knew a tip's Stripe Customer, so diver erasure
// could raise no obligation against the one Stripe holds. These three are the
// whole contract — recorded once, never overwritten, never across accounts.
describe("recordCheckoutStripeCustomer", () => {
  it("records the Customer id once and ignores a replayed event", async () => {
    const { db, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");
    expect(row.stripeCustomerId).toBeNull();

    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: row.stripeSessionId,
        stripeCustomerId: "cus_tipper",
      }),
    ).toBe(true);
    const [first] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, row.id));
    expect(first?.stripeCustomerId).toBe("cus_tipper");

    // Write-once: a redelivered webhook moves nothing, and Stripe's first
    // word stands rather than being overwritten by a later payload.
    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: row.stripeSessionId,
        stripeCustomerId: "cus_second_delivery",
      }),
    ).toBe(false);
    const [second] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, row.id));
    expect(second?.stripeCustomerId).toBe("cus_tipper");
  });

  it("refuses a connected account that is not this tip's", async () => {
    const { db, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");

    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: row.stripeSessionId,
        stripeCustomerId: "cus_evil",
        expectedAccountId: "acct_evil",
      }),
    ).toBe(false);
    const [untouched] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, row.id));
    expect(untouched?.stripeCustomerId).toBeNull();

    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: row.stripeSessionId,
        stripeCustomerId: "cus_tipper",
        expectedAccountId: "acct_test",
      }),
    ).toBe(true);
  });

  it("moves nothing for an unknown session id", async () => {
    const { db } = await tipContext();
    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: "cs_unknown",
        stripeCustomerId: "cus_nobody",
      }),
    ).toBe(false);
  });
});

describe("refreshCheckoutFromStripe", () => {
  it("records the Customer id the direct read carries, then settles the tip", async () => {
    // The recap page's webhook-less fallback is the only path that runs when a
    // delivery never arrives, so it has to learn the Customer id too — the
    // erasure ledger has no other source for it.
    const { db, shop, bookingId } = await tipContext();
    const started = await startTipCheckout(db, tipInput(bookingId), fakeCheckout());
    if (!started.ok) throw new Error("expected ok");
    const [row] = await tipRowsFor(db, bookingId);
    if (!row) throw new Error("tip row missing");

    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      row.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return {
            status: "ok",
            session: {
              stripeSessionId: row.stripeSessionId,
              stripeStatus: "complete",
              paymentStatus: "paid",
              checkoutUrl: null,
              amountTotalCents: 1000,
              taxAmountCents: null,
              stripeCustomerId: "cus_tip_refreshed",
              expiresAt: new Date("2099-01-01T00:00:00Z"),
            },
          };
        },
      }),
    );
    expect(refreshed?.status).toBe("completed");
    const [settled] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, row.id));
    expect(settled?.stripeCustomerId).toBe("cus_tip_refreshed");
  });
});
