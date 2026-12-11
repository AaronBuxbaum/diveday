import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import { startBookingCheckout } from "@/db/money/checkouts";
import { setBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { setShopTimezone } from "@/db/shop-setup/shops";
import { setShopFeature, setShopTaxEnabled } from "@/db/shop-setup/shops.test-support";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail } from "@/test/fakes";
import { sendDueCheckoutRecoveries } from "./store";

const ctx = fileScopedShopContext();

const NOW = new Date("2026-08-01T12:00:00Z");
const HOUR_MS = 60 * 60 * 1000;

/** The shared checkout stub; sessions expire relative to this file's `NOW`, where the scan runs. */
function fakeCheckoutProvider(
  retrieve: CheckoutProvider["retrieveCheckoutSession"],
): CheckoutProvider {
  const stub = fakeCheckout({ retrieveCheckoutSession: retrieve });
  return fakeCheckout({
    retrieveCheckoutSession: retrieve,
    async createCheckoutSession(request) {
      const session = await stub.createCheckoutSession(request);
      if (session.status !== "created") return session;
      return { ...session, expiresAt: new Date(NOW.getTime() + 24 * HOUR_MS) };
    },
  });
}

const stillOpen: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "open",
    paymentStatus: "unpaid",
    checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1",
    amountTotalCents: 18_000,
    taxAmountCents: null,
    // An open session has no Customer: Stripe mints one only `if_required`.
    stripeCustomerId: null,
    expiresAt: new Date(NOW.getTime() + 24 * HOUR_MS),
  },
});

const alreadyPaid: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "complete",
    paymentStatus: "paid",
    checkoutUrl: null,
    amountTotalCents: 18_000,
    taxAmountCents: null,
    stripeCustomerId: "cus_recovered",
    expiresAt: NOW,
  },
});

const alreadyPaidWithTax: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "complete",
    paymentStatus: "paid",
    checkoutUrl: null,
    amountTotalCents: 19_800,
    taxAmountCents: 1_800,
    stripeCustomerId: "cus_recovered_with_tax",
    expiresAt: NOW,
  },
});

/** A connected shop, one priced future trip, one pending checkout `hoursAgo` old. */
async function pendingCheckoutContext(hoursAgo: number, partySize: 1 | 2 = 1, taxEnabled = false) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const upcoming = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = upcoming.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  // Pinned safely after NOW regardless of the seed's own (real-clock-relative)
  // dates — the departed-trip check below needs a trip that's still upcoming
  // by default, with individual tests free to backdate it themselves.
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: new Date(NOW.getTime() + 48 * HOUR_MS),
    endsAt: new Date(NOW.getTime() + 48 * HOUR_MS + 3 * HOUR_MS),
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: 18_000,
  });
  if (taxEnabled) await setShopTaxEnabled(db, shop.id, true);
  const party = await createBookingParty(
    db,
    partySize === 2
      ? [
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Casey Cart",
            email: "casey-cart@example.com",
          },
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Robin Cart",
            email: "robin-cart@example.com",
          },
        ]
      : [
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Casey Cart",
            email: "casey-cart@example.com",
          },
        ],
  );
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingIds = party.bookings.map((b) => b.bookingId);

  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: reef.id,
      bookingIds,
      customerEmail: "casey-cart@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckoutProvider(stillOpen),
  );
  if (!started.ok) throw new Error(`checkout start failed: ${started.reason}`);

  // Backdate creation so the recovery delay has (or hasn't) elapsed.
  await db
    .update(checkoutsOfEitherPurpose)
    .set({ createdAt: new Date(NOW.getTime() - hoursAgo * HOUR_MS) })
    .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));

  return { db, shop, tripId: reef.id, checkoutId: started.checkout.id, bookingIds };
}

describe("sendDueCheckoutRecoveries", () => {
  it("sends a recovery email for a stale, still-open checkout, and never sends it twice", async () => {
    const { db, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(1);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0].kind).toBe("checkout_recovery");
    expect((email.sent[0] as { to: string }).to).toBe("casey-cart@example.com");
    // Commercial, so it carries a way out (ADR 20260814-checkout-recovery-is-commercial).
    expect((email.sent[0] as { unsubscribeUrl: string }).unsubscribeUrl).toMatch(
      /\/unsubscribe\/[A-Za-z0-9_-]+$/,
    );

    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).not.toBeNull();

    // Re-running must not send a second time.
    const again = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(again.sent).toBe(0);
    expect(email.sent).toHaveLength(1);
  });

  it("writes in the language the diver booked in, not the shop's", async () => {
    const { db } = await pendingCheckoutContext(3);
    await db
      .update(peopleWithRemoved)
      .set({ locale: "es-ES" })
      .where(eq(peopleWithRemoved.email, "casey-cart@example.com"));
    const email = fakeEmail();
    await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(email.sent[0]).toMatchObject({ kind: "checkout_recovery", locale: "es-ES" });
  });

  it("waits for the shop's waking hours, and sends once they open", async () => {
    const { db, shop, checkoutId } = await pendingCheckoutContext(3);
    // 12:00 UTC is 22:00 in Sydney: a commercial nudge does not reach a diver then.
    await setShopTimezone(db, shop.id, "Australia/Sydney");
    const email = fakeEmail();
    const night = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    // A sleeping shop is not read at all, so it cannot take a slot from a shop that is awake.
    expect(night).toMatchObject({ scanned: 0, sent: 0, deferred: 0 });
    expect(email.sent).toHaveLength(0);

    // 22:00 UTC is 08:00 the next morning there.
    const morning = await sendDueCheckoutRecoveries(db, {
      now: new Date("2026-08-01T22:00:00Z"),
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(morning.sent).toBe(1);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).not.toBeNull();
  });

  it("never sends at 3 AM shop time, however large the batch", async () => {
    const { db, shop } = await pendingCheckoutContext(3);
    // 12:00 UTC is 03:00 at UTC-9.
    await setShopTimezone(db, shop.id, "Etc/GMT+9");
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
      batchLimit: 1,
    });
    expect(summary).toMatchObject({ scanned: 0, sent: 0 });
    expect(email.sent).toHaveLength(0);
  });

  it("holds the claim while sending, so an overlapping run cannot send the same nudge", async () => {
    const { db } = await pendingCheckoutContext(3);
    const inner = fakeEmail();
    let overlap: Awaited<ReturnType<typeof sendDueCheckoutRecoveries>> | undefined;
    const provider = {
      async send(notification: Parameters<typeof inner.provider.send>[0]) {
        overlap = await sendDueCheckoutRecoveries(db, {
          now: NOW,
          emailProvider: inner.provider,
          checkoutProvider: fakeCheckoutProvider(stillOpen),
        });
        return inner.provider.send(notification);
      },
    };
    const outer = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(outer.sent).toBe(1);
    expect(overlap?.sent).toBe(0);
    expect(inner.sent).toHaveLength(1);
  });

  it("gives the claim back when the send failed and nothing queued a retry", async () => {
    const { db, checkoutId } = await pendingCheckoutContext(3);
    const down = fakeEmail({ status: "not_configured" });
    const failed = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: down.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(failed.failed).toBe(1);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();

    const up = fakeEmail();
    const retried = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: up.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(retried.sent).toBe(1);
  });

  it("switched off, a paid session is still reconciled and a stale one expires, no email goes", async () => {
    const { db, shop, tripId, checkoutId: paidId } = await pendingCheckoutContext(3);
    await setShopFeature(db, shop.id, "checkoutRecovery", false);

    // Two more pending checkouts on the same trip: one Stripe has let expire,
    // one Stripe still reports open and unpaid (the one a reminder would nudge).
    async function anotherCheckout(fullName: string, email: string, sessionId: string) {
      const party = await createBookingParty(db, [
        { actor: "staff" as const, shopId: shop.id, tripId, fullName, email },
      ]);
      if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
      const opened = fakeCheckout();
      const started = await startBookingCheckout(
        db,
        {
          shopId: shop.id,
          tripId,
          bookingIds: party.bookings.map((b) => b.bookingId),
          customerEmail: email,
          successUrl: "https://diveday.example/return",
          cancelUrl: "https://diveday.example/cancel",
          describeLine: ({ tripTitle }) => tripTitle,
        },
        fakeCheckout({
          async createCheckoutSession(request) {
            const session = await opened.createCheckoutSession(request);
            if (session.status !== "created") return session;
            return {
              ...session,
              stripeSessionId: sessionId,
              checkoutUrl: `https://checkout.stripe.com/c/pay/${sessionId}`,
              expiresAt: new Date(NOW.getTime() + 24 * HOUR_MS),
            };
          },
        }),
      );
      if (!started.ok) throw new Error(`checkout start failed: ${started.reason}`);
      await db
        .update(checkoutsOfEitherPurpose)
        .set({ createdAt: new Date(NOW.getTime() - 3 * HOUR_MS) })
        .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));
      return started.checkout.id;
    }
    const staleId = await anotherCheckout("Sam Stale", "sam-stale@example.com", "cs_stale");
    const openId = await anotherCheckout("Olu Open", "olu-open@example.com", "cs_open");

    const byStripe: CheckoutProvider["retrieveCheckoutSession"] = async (account, sessionId) => {
      if (sessionId === "cs_stale") {
        const open = await stillOpen(account, sessionId);
        if (open.status !== "ok") return open;
        return {
          ...open,
          session: { ...open.session, stripeSessionId: sessionId, stripeStatus: "expired" },
        };
      }
      if (sessionId === "cs_open") return stillOpen(account, sessionId);
      return alreadyPaid(account, sessionId);
    };
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(byStripe),
    });

    expect(summary).toMatchObject({ scanned: 3, resolved: 2, switchedOff: 1, sent: 0 });
    expect(email.sent).toHaveLength(0);
    const rows = await db
      .select({
        id: checkoutsOfEitherPurpose.id,
        status: checkoutsOfEitherPurpose.status,
        sentAt: checkoutsOfEitherPurpose.abandonedRecoverySentAt,
      })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.shopId, shop.id));
    const statusOf = (id: string) => rows.find((r) => r.id === id);
    expect(statusOf(paidId)).toMatchObject({ status: "completed", sentAt: null });
    expect(statusOf(staleId)).toMatchObject({ status: "expired", sentAt: null });
    expect(statusOf(openId)).toMatchObject({ status: "pending", sentAt: null });
  });

  /**
   * The consent half of ADR 20260814-checkout-recovery-is-commercial. The
   * recipient here is an address on a checkout row, not a booking's diver, so
   * the opt-out has to be resolved through that address — and where it cannot
   * be resolved, the mail does not go.
   */
  describe("as a commercial send", () => {
    it("never nudges someone who has opted out of courtesy email", async () => {
      const { db, shop } = await pendingCheckoutContext(3);
      await db
        .update(peopleWithRemoved)
        .set({ courtesyEmailOptOutAt: new Date(NOW.getTime() - 24 * HOUR_MS) })
        .where(
          and(
            eq(peopleWithRemoved.shopId, shop.id),
            eq(peopleWithRemoved.email, "casey-cart@example.com"),
          ),
        );

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      expect(summary).toMatchObject({ sent: 0, optedOut: 1 });
      expect(email.sent).toHaveLength(0);
      // Left unsent, not marked sent: an opt-out is not a delivery, and the row
      // must not carry a dedup stamp claiming this person was emailed.
      const [row] = await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.shopId, shop.id));
      expect(row?.abandonedRecoverySentAt).toBeNull();
    });

    it("does not send to an address no person in the shop answers to", async () => {
      // The checkout's own address, changed to one nobody holds — the case a
      // party checkout can produce, where the submitter is not a diver on it.
      const { db, checkoutId } = await pendingCheckoutContext(3);
      await db
        .update(checkoutsOfEitherPurpose)
        .set({ customerEmail: "someone-else@example.com" })
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      // There is no opt-out to honour and no token to mint against, and a
      // commercial mail with no way out of it does not go. Counted rather than
      // silently dropped, and never counted as a passed consent check.
      expect(summary).toMatchObject({ sent: 0, unaddressable: 1, optedOut: 0 });
      expect(email.sent).toHaveLength(0);
      const [row] = await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
      // Deliberately still pending: a person row can appear later, and the
      // session ages out of the scan on its own expiry either way.
      expect(row?.status).toBe("pending");
      expect(row?.abandonedRecoverySentAt).toBeNull();
    });

    it("matches the address case-insensitively, like every other people lookup", async () => {
      const { db, checkoutId } = await pendingCheckoutContext(3);
      await db
        .update(checkoutsOfEitherPurpose)
        .set({ customerEmail: "Casey-Cart@Example.com" })
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      // A capitalised address is the same person — resolving it as "nobody"
      // would silently turn the opt-out check into a no-op for that recipient.
      expect(summary).toMatchObject({ sent: 1, unaddressable: 0 });
      expect(email.sent).toHaveLength(1);
    });
  });

  it("does not fire before the recovery delay has elapsed", async () => {
    const { db } = await pendingCheckoutContext(0.5);
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(summary.sent).toBe(0);
    expect(email.sent).toHaveLength(0);
  });

  it("reconciles with Stripe first and never emails a checkout that already paid", async () => {
    const { db, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(alreadyPaid),
    });

    expect(summary.sent).toBe(0);
    expect(summary.resolved).toBe(1);
    expect(email.sent).toHaveLength(0);

    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.status).toBe("completed");
    // The scan records the Customer too: a checkout no webhook closed is seen only here.
    expect(row?.stripeCustomerId).toBe("cus_recovered");
  });

  it("never emails 'finish paying' for a no-cost order Stripe already completed", async () => {
    // A code that takes the whole total: no card, a complete session, zero due.
    const { db, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(async () => ({
        status: "ok",
        session: {
          stripeSessionId: "cs_1",
          stripeStatus: "complete",
          paymentStatus: "no_payment_required",
          checkoutUrl: "https://checkout.stripe.test/cs_1",
          amountTotalCents: 0,
          taxAmountCents: null,
          stripeCustomerId: null,
          expiresAt: NOW,
        },
      })),
    });

    expect(summary).toMatchObject({ sent: 0, resolved: 1 });
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.status).toBe("completed");
    expect(row?.settledTotalCents).toBe(0);
  });

  it("keeps Stripe tax when recovery resolves a paid tax-enabled checkout", async () => {
    const { db, checkoutId, bookingIds } = await pendingCheckoutContext(3, 1, true);
    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(alreadyPaidWithTax),
    });

    expect(summary).toMatchObject({ sent: 0, resolved: 1 });
    const [checkout] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(checkout?.taxCents).toBe(1_800);
    const [bookingTax] = await db
      .select({ taxCents: checkoutBookingsOfEitherPurpose.taxCents })
      .from(checkoutBookingsOfEitherPurpose)
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
          eq(checkoutBookingsOfEitherPurpose.bookingId, bookingIds[0] ?? ""),
        ),
      );
    expect(bookingTax?.taxCents).toBe(1_800);
  });

  it("never sends when Stripe can't be reached to reconcile — the ambiguous case is not license to send", async () => {
    const { db, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    const failing: CheckoutProvider["retrieveCheckoutSession"] = async () => ({ status: "failed" });
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(failing),
    });

    expect(summary.sent).toBe(0);
    expect(summary.unreconciled).toBe(1);
    expect(summary.resolved).toBe(0);
    expect(email.sent).toHaveLength(0);

    // Not marked recovered, not marked completed — still pending, retryable next run.
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.status).toBe("pending");
    expect(row?.abandonedRecoverySentAt).toBeNull();
  });

  it("never scans a checkout whose Stripe session has already closed", async () => {
    const { db, checkoutId } = await pendingCheckoutContext(3);
    await db
      .update(checkoutsOfEitherPurpose)
      .set({ expiresAt: NOW })
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: fakeEmail().provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(summary.scanned).toBe(0);
  });

  it("never emails a checkout whose trip was canceled since it started", async () => {
    const { db, tripId, checkoutId } = await pendingCheckoutContext(3);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, tripId));

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    // Permanently disqualified — written back as expired so it can't keep
    // occupying every future run's batch (see the starvation test below).
    expect(row?.status).toBe("expired");
  });

  it("never emails a party checkout when one of its divers was since canceled", async () => {
    const { db, bookingIds, checkoutId } = await pendingCheckoutContext(3, 2);
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingIds[1]));

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    expect(row?.status).toBe("expired");
  });

  /**
   * Layer 3 re-review (dde-3 #3): a seat the desk released (turned away, or
   * marked not here) is not held, so "your spot is still held" is false. The
   * release withdraws the checkout itself; this is the scan's own guard for
   * a row that reaches it pending anyway.
   */
  it("never emails a checkout whose seat the desk has since released", async () => {
    const { db, bookingIds, checkoutId } = await pendingCheckoutContext(3);
    await db
      .update(bookings)
      .set({ status: "no_show", turnedAwayAt: NOW, turnedAwayReason: "payment" })
      .where(eq(bookings.id, bookingIds[0]));

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.status).toBe("expired");
  });

  it("catches a release that lands mid-batch, before this candidate's send", async () => {
    const { db, shop, bookingIds } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    const releaseMidLookup: CheckoutProvider["retrieveCheckoutSession"] = async () => {
      await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingIds[0]));
      return stillOpen(shop.id, "cs_1");
    };

    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(releaseMidLookup),
    });

    expect(summary.sent).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(email.sent).toHaveLength(0);
  });

  it("never emails a checkout for a trip that already departed, even though it stays 'scheduled'", async () => {
    const { db, tripId, checkoutId } = await pendingCheckoutContext(3);
    // Trips never leave "scheduled" on departure — only a backdated startsAt
    // simulates a boat that already sailed.
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(NOW.getTime() - HOUR_MS),
        endsAt: new Date(NOW.getTime() - HOUR_MS / 2),
      })
      .where(eq(tripsWithDeleted.id, tripId));

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(0);
    expect(summary.departed).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    expect(row?.status).toBe("expired");
  });

  it("drops a permanently-disqualified checkout out of the scan so it can't starve future batches", async () => {
    const { db, tripId, checkoutId } = await pendingCheckoutContext(3);
    // Trips never leave "scheduled" on departure — only a backdated startsAt
    // simulates a boat that already sailed.
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(NOW.getTime() - HOUR_MS),
        endsAt: new Date(NOW.getTime() - HOUR_MS / 2),
      })
      .where(eq(tripsWithDeleted.id, tripId));

    const email = fakeEmail();
    const first = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(first.scanned).toBe(1);
    expect(first.departed).toBe(1);

    // Same clock, same candidate pool — a stuck "pending" row would be
    // scanned again on every future tick forever, capable of filling
    // BATCH_LIMIT with nothing-but-departed rows and starving genuinely due
    // checkouts. Marking it terminal on first sight means the second run
    // finds nothing left to scan at all.
    const second = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });
    expect(second.scanned).toBe(0);
    expect(second.departed).toBe(0);

    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.status).toBe("expired");
  });

  it("catches a settlement that lands mid-batch, after the pre-loop snapshot but before this candidate's send (Codex finding)", async () => {
    const { db, shop, bookingIds, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    // The batch-start "already settled" snapshot runs before any Stripe
    // lookup; simulating a counter-cash payment landing *during* this
    // candidate's own Stripe round trip — after that snapshot was taken —
    // is exactly the gap the fresh in-loop re-check has to close.
    const settleMidLookup: CheckoutProvider["retrieveCheckoutSession"] = async () => {
      await setBookingPayment(db, {
        shopId: shop.id,
        bookingId: bookingIds[0],
        status: "paid",
        currency: "usd",
        amountCents: 18_000,
        provider: null,
        note: "Paid cash at the counter, mid-batch",
      });
      return stillOpen(shop.id, "cs_1");
    };

    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(settleMidLookup),
    });

    expect(summary.sent).toBe(0);
    expect(summary.settled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    expect(row?.status).toBe("expired");
  });

  it("catches a cancellation that lands mid-batch, after the pre-loop snapshot but before this candidate's send (Codex finding)", async () => {
    const { db, shop, bookingIds, checkoutId } = await pendingCheckoutContext(3);
    const email = fakeEmail();
    // Same gap as the settlement race above, but for staff cancelling the
    // linked booking mid-Stripe-lookup instead of settling it — the
    // batch-start "already cancelled" snapshot can't see a cancellation that
    // happens after it was taken.
    const cancelMidLookup: CheckoutProvider["retrieveCheckoutSession"] = async () => {
      await cancelBooking(db, shop.id, bookingIds[0]);
      return stillOpen(shop.id, "cs_1");
    };

    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(cancelMidLookup),
    });

    expect(summary.sent).toBe(0);
    expect(summary.cancelled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    expect(row?.status).toBe("expired");
  });

  it("never emails a party checkout when a linked booking already settled through another channel", async () => {
    const { db, shop, bookingIds, checkoutId } = await pendingCheckoutContext(3, 2);
    // A counter cash payment (or a staff-created order, or a manual waiver)
    // writes booking_payments directly — this Stripe session never hears
    // about it, and Stripe itself still reports the session open.
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: bookingIds[1],
      status: "paid",
      currency: "usd",
      amountCents: 18_000,
      provider: null,
      note: "Paid cash at the counter",
    });

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    expect(summary.sent).toBe(0);
    expect(summary.settled).toBe(1);
    expect(email.sent).toHaveLength(0);
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.abandonedRecoverySentAt).toBeNull();
    expect(row?.status).toBe("expired");
  });

  /**
   * Erasure (ADR 20260802-diver-data-erasure) cancels no booking and settles
   * no payment, so an erased diver with an open, unexpired checkout on a
   * future trip trips none of the disqualifiers above. Before
   * `booking_checkouts.customer_email` was part of the scrub, the next daily
   * tick mailed the address the shop had just told them it destroyed.
   */
  it("never emails a diver whose record has been erased", async () => {
    const { db, shop, checkoutId } = await pendingCheckoutContext(3);
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
      );
    const [casey] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Casey Cart")),
      );
    if (!owner || !casey) throw new Error("fixture people missing");

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: casey.id,
      actorPersonId: owner.id,
    });
    if (!erased.ok) throw new Error(`erasure refused: ${erased.reason}`);

    const email = fakeEmail();
    const summary = await sendDueCheckoutRecoveries(db, {
      now: NOW,
      emailProvider: email.provider,
      checkoutProvider: fakeCheckoutProvider(stillOpen),
    });

    // The checkout is still a live candidate — the scan finds it, reconciles
    // it with Stripe, and has nowhere to send it.
    expect(summary.scanned).toBe(1);
    expect(summary.sent).toBe(0);
    expect(email.sent).toHaveLength(0);

    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    expect(row?.customerEmail).toBeNull();
    expect(row?.abandonedRecoverySentAt).toBeNull();
  });
});
