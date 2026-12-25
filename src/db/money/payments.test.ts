import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { cancelBooking } from "@/db/bookings/bookings";
import { type PaymentStatus, paymentStatus, tripsWithDeleted } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { isFinalPaymentStatus, paymentTransitionRefusal } from "@/lib/money/payment-transition";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment, settleReceipt } from "@/test/seat-payment";
import { sourcesDisagreeBecause } from "@/test/seat-source-check";
import { getBookingPayment, listBookingPaymentEvents } from "./payments";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function paymentContext() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  return { db, shop, reef, entry };
}

describe("booking payments", () => {
  it("gates a pay-to-board trip on payment state, fail-closed to unpaid", async () => {
    const { db, shop, reef, entry } = await paymentContext();
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: reef.id,
      requiresWaiver: false,
      minimumCertificationLevel: null,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: true,
    });

    // No payment row yet → blocked.
    expect((await getBookingReadiness(db, shop.id, entry.booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "payment_due" }),
    );

    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "deposit_paid",
      currency: "usd" as const,
      amountCents: 6000,
    });
    expect(await getBookingReadiness(db, shop.id, entry.booking.id)).toEqual({
      status: "ready",
      blockers: [],
    });

    // A refund re-opens the gate.
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "refunded",
      currency: "usd" as const,
    });
    expect((await getBookingReadiness(db, shop.id, entry.booking.id))?.blockers).toContainEqual(
      expect.objectContaining({ code: "payment_refunded" }),
    );
  });

  it("keeps one current payment row per booking and is tenant-safe", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 18000,
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "waived",
      currency: "usd" as const,
    });
    const payment = await getBookingPayment(db, shop.id, entry.booking.id);
    expect(payment?.status).toBe("waived");

    expect(
      await setBookingPayment(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
      }),
    ).toBeNull();
  });
});

describe("setBookingPaymentIfNotFinal", () => {
  // The rule lives in `paymentTransitionRefusal` (src/lib/money/payment-transition.ts)
  // and its properties attack it there. This is the other half: for every
  // current status, provider and attempted status, the locked writer leaves the
  // status alone exactly when the rule refuses, and writes it otherwise.
  it("agrees with the transition rule for every pair of statuses", async () => {
    const { db, shop, reef, entry } = await paymentContext();
    await db
      .update(tripsWithDeleted)
      .set({ priceCents: null })
      .where(eq(tripsWithDeleted.id, reef.id));
    const rollback = new Error("rollback one pair");
    const disagreements: string[] = [];
    const seats = [
      { paidBy: "by hand", provider: null, handHeldCents: 0 },
      { paidBy: "by card", provider: "stripe", handHeldCents: 0 },
      { paidBy: "by card and cash", provider: "stripe", handHeldCents: 4_000 },
    ];
    for (const { paidBy, provider, handHeldCents } of seats) {
      for (const currentStatus of paymentStatus.enumValues) {
        for (const next of paymentStatus.enumValues) {
          let after: PaymentStatus | undefined;
          let returned: PaymentStatus | undefined;
          let alsoByHand = false;
          await db
            .transaction(async (tx) => {
              const shared = {
                shopId: shop.id,
                bookingId: entry.booking.id,
                currency: "usd" as const,
                amountCents: 10_000,
                handHeldCents,
                provider,
                // One source throughout, so only the status rule can decide.
                providerRef: "pi_same_source",
              };
              const before = await setBookingPayment(tx, { ...shared, status: currentStatus });
              alsoByHand = before?.alsoByHand === true;
              const row = await settleReceipt(tx, { ...shared, status: next });
              returned = row?.status;
              after = (await getBookingPayment(tx, shop.id, entry.booking.id))?.status;
              throw rollback;
            })
            .catch((error) => {
              if (error !== rollback) throw error;
            });
          const refusal = paymentTransitionRefusal(
            { status: currentStatus, provider, alsoByHand },
            { status: next, takesNewMoney: true },
            "provider",
          );
          if (isCapturedPaymentStatus(currentStatus)) expect(alsoByHand).toBe(handHeldCents > 0);
          // A deposit event replayed after the balance settled keeps "paid", and so does any event beside cash.
          const keepsPaid = next === "deposit_paid" || handHeldCents > 0;
          const written =
            currentStatus === "paid" && keepsPaid && !isFinalPaymentStatus(next) ? "paid" : next;
          const expected = refusal === null ? written : currentStatus;
          // A refusal still answers with the payment as it stands.
          if (after !== expected || returned !== expected) {
            disagreements.push(
              `${paidBy}: ${currentStatus} -> ${next} gave ${after} (returned ${returned}), rule says ${expected}`,
            );
          }
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("refuses to write a lesser status over a refunded or waived row", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "refunded",
      currency: "usd" as const,
      providerRef: "re_original",
    });

    const result = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        providerRef: "cs_replay",
      }),
    );
    expect(result?.status).toBe("refunded");
    expect(result?.providerRef).toBe("re_original");
    expect((await getBookingPayment(db, shop.id, entry.booking.id))?.status).toBe("refunded");
  });

  // A refund or a waive is not reconciled against the payment's source: it
  // ends the history whatever provider reference it arrives with.
  it("writes a final status from a different provider source without holding it", async () => {
    sourcesDisagreeBecause("no provider settles a seat as refunded");
    const { db, shop, entry } = await paymentContext();
    for (const final of ["refunded", "waived"] as const) {
      const result = await db.transaction(async (tx) => {
        const shared = { shopId: shop.id, bookingId: entry.booking.id, currency: "usd" as const };
        await setBookingPayment(tx, {
          ...shared,
          status: "paid",
          amountCents: 18_000,
          provider: "stripe",
          providerRef: "pi_original",
        });
        const row = await settleReceipt(tx, {
          ...shared,
          status: final,
          amountCents: 0,
          provider: "stripe",
          providerRef: "re_other_source",
        });
        return { returned: row?.status, providerRef: row?.providerRef };
      });
      expect(result, final).toEqual({ returned: final, providerRef: "re_other_source" });
    }
  });

  it("writes normally when there is no existing row or the existing row is not final", async () => {
    const { db, shop, entry } = await paymentContext();

    const first = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "deposit_paid",
        currency: "usd" as const,
        amountCents: 6000,
      }),
    );
    expect(first?.status).toBe("deposit_paid");

    const second = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        amountCents: 18000,
      }),
    );
    expect(second?.status).toBe("paid");
  });

  it("always writes a final status as the input regardless of the current one", async () => {
    sourcesDisagreeBecause("no provider settles a seat as refunded");
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 18000,
    });

    const refunded = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "refunded",
        currency: "usd" as const,
        amountCents: 0,
      }),
    );
    expect(refunded?.status).toBe("refunded");
  });

  // A security review of the original CR-004 fix found the `FOR UPDATE` guard
  // took no lock at all on a booking's *first* payment event, because
  // `SELECT ... FOR UPDATE` against zero matching `booking_payments` rows
  // locks nothing — exactly the case here, since neither write below has a
  // pre-existing row. `setBookingPayment`/`setBookingPaymentIfNotFinal` now
  // both lock the always-existing `bookings` row instead (`payments.ts`'s
  // `withBookingPaymentLock`), so a staff write and a webhook cascade
  // serialize regardless of whether `booking_payments` has a row yet. PGlite
  // is single-connection and can't exhibit the actual race (same limitation
  // documented in src/db/bookings/bookings/) — these tests are the sequential
  // regression check that the locking rewrite didn't change either
  // function's observable behavior, not a reproduction of the race itself.
  it("refuses a regression even when the refund/waive itself was the booking's first-ever payment write", async () => {
    const { db, shop, entry } = await paymentContext();
    // No prior setBookingPayment call for this booking — the exact "no row
    // yet" condition that made the old FOR UPDATE guard a no-op.
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();

    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "waived",
      currency: "usd" as const,
    });

    const result = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        providerRef: "cs_late_webhook",
      }),
    );
    expect(result?.status).toBe("waived");
    expect((await getBookingPayment(db, shop.id, entry.booking.id))?.status).toBe("waived");
  });

  // A provider-webhook reconciliation write (checkout/order payment cascade)
  // must never attribute money to a seat that's already been released — the
  // status check has to run under the same lock that guards the write, not
  // via an earlier unlocked read by the caller, otherwise a self-cancellation
  // racing in between could still leave a phantom "paid" record on a
  // cancelled booking (Codex finding). PGlite is single-connection so this is
  // the sequential regression check (see the comment above), not a
  // reproduction of the actual race.
  it("refuses to pay a canceled booking, even with no prior payment row", async () => {
    const { db, shop, entry } = await paymentContext();
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();
    await cancelBooking(db, shop.id, entry.booking.id);

    const result = await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        providerRef: "cs_after_cancel",
      }),
    );
    expect(result).toBeNull();
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();
  });
});

// DATA-M3: `booking_payments` is one mutable row — a refund overwrites the
// capture it reverses — so before this trail the only record that a booking was
// ever paid, for how much and against which Stripe object, lived at Stripe.
// These are the contract for the local ledger (ADR
// 20260803-booking-payment-events).
describe("booking_payment_events (append-only money trail)", () => {
  it("records the capture a refund later overwrote, with both amounts intact", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 18_000,
      provider: "stripe",
      providerRef: "cs_capture",
      operation: "checkout_settled",
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "refunded",
      currency: "usd" as const,
      amountCents: 18_000,
      provider: "stripe",
      providerRef: "re_reversal",
      operation: "cancellation_refund",
    });

    // The current row keeps only the reversal…
    const current = await getBookingPayment(db, shop.id, entry.booking.id);
    expect(current?.status).toBe("refunded");
    expect(current?.providerRef).toBe("re_reversal");
    expect(current?.amountCents).toBe(0);

    // …while the trail still knows money actually arrived, and against what.
    const events = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.status)).toEqual(["refunded", "paid"]);
    expect(events.map((event) => event.operation)).toEqual([
      "cancellation_refund",
      "checkout_settled",
    ]);
    const [reversal, capture] = events;
    expect(capture?.previousStatus).toBeNull();
    expect(capture?.providerRef).toBe("cs_capture");
    expect(capture?.amountCents).toBe(18_000);
    expect(capture?.currency).toBe("usd");
    expect(reversal?.previousStatus).toBe("paid");
    expect(reversal?.providerRef).toBe("re_reversal");
  });

  it("records a hand mark's method and who made it, on the row and on its trail row", async () => {
    const { db, shop, entry } = await paymentContext();
    const staffer = entry.person.id;
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 12_000,
      method: "cash",
      recordedByPersonId: staffer,
    });

    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      amountCents: 12_000,
      method: "cash",
      recordedByPersonId: staffer,
      provider: null,
    });
    const [event] = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(event).toMatchObject({
      operation: "manual_mark",
      amountCents: 12_000,
      method: "cash",
      recordedByPersonId: staffer,
    });

    // The same money taken another way is a transition worth a trail row.
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 12_000,
      method: "card",
      recordedByPersonId: staffer,
    });
    expect(await listBookingPaymentEvents(db, shop.id, entry.booking.id)).toHaveLength(2);
  });

  it("defaults an unannotated write to manual_mark — a staff member setting it by hand", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "waived",
      currency: "usd" as const,
    });
    const [event] = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(event?.operation).toBe("manual_mark");
    expect(event?.status).toBe("waived");
    expect(event?.amountCents).toBeNull();
  });

  // The self-healing checkout cascade deliberately re-runs on every webhook
  // redelivery (markCheckoutPaidBySessionId). If each replay appended, this
  // table would be a delivery log rather than a money history.
  it("appends nothing when a replayed write changes nothing material", async () => {
    const { db, shop, entry } = await paymentContext();
    const write = () =>
      setBookingPayment(db, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        amountCents: 18_000,
        provider: "stripe",
        providerRef: "cs_replay",
        operation: "checkout_settled",
      });
    await write();
    await write();
    await write();
    expect(await listBookingPaymentEvents(db, shop.id, entry.booking.id)).toHaveLength(1);
  });

  // A status word that doesn't move is not the same as nothing happening: a
  // deposit topped up to the full fare is a real transition.
  it("appends when only the amount moved, keeping the status word unchanged", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 6_000,
      operation: "checkout_settled",
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 18_000,
      operation: "order_settled",
    });
    const events = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(events.map((event) => event.amountCents)).toEqual([18_000, 6_000]);
    expect(events[0]?.previousStatus).toBe("paid");
  });

  // Failure path: a refused write mutates nothing, so it must leave no trail
  // row either — otherwise the ledger would claim a transition that never
  // happened.
  it("appends nothing when setBookingPaymentIfNotFinal refuses a regression", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "refunded",
      currency: "usd" as const,
      operation: "cancellation_refund",
    });
    await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        providerRef: "cs_replay",
        operation: "checkout_settled",
      }),
    );
    const events = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("refunded");
  });

  it("appends nothing when the write is refused for a canceled booking", async () => {
    const { db, shop, entry } = await paymentContext();
    await cancelBooking(db, shop.id, entry.booking.id);
    await db.transaction((tx) =>
      settleReceipt(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        operation: "checkout_settled",
      }),
    );
    expect(await listBookingPaymentEvents(db, shop.id, entry.booking.id)).toEqual([]);
  });

  // The trail is money data; another shop must not be able to read it, exactly
  // like `getBookingPayment`/`paymentsByBooking`.
  it("is tenant-scoped — another shop reads no events for the same booking id", async () => {
    const { db, shop, entry } = await paymentContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd" as const,
      amountCents: 18_000,
      operation: "checkout_settled",
    });
    expect(
      await listBookingPaymentEvents(db, "00000000-0000-4000-8000-000000000000", entry.booking.id),
    ).toEqual([]);
  });

  // The trail is written inside the caller's transaction, under the same
  // per-booking lock as the mutation. A rollback must take both or neither —
  // an event describing a payment that never committed is worse than no event.
  it("rolls back with the mutation it records", async () => {
    const { db, shop, entry } = await paymentContext();
    await expect(
      db.transaction(async (tx) => {
        await settleReceipt(tx, {
          shopId: shop.id,
          bookingId: entry.booking.id,
          status: "paid",
          currency: "usd" as const,
          amountCents: 18_000,
          operation: "checkout_settled",
        });
        throw new Error("caller failed after the payment write");
      }),
    ).rejects.toThrow("caller failed after the payment write");

    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toBeNull();
    expect(await listBookingPaymentEvents(db, shop.id, entry.booking.id)).toEqual([]);
  });

  // `booking_payments` is a view over these entries: the
  // booking's state is whatever its newest entry says, by write order.
  it("folds the newest entry by write order, even when two share a clock instant", async () => {
    const { db, shop, entry } = await paymentContext();
    const base = {
      shopId: shop.id,
      bookingId: entry.booking.id,
      currency: "usd" as const,
      provider: "stripe",
      providerRef: "cs_fold",
    } as const;
    await db.transaction(async (tx) => {
      // One transaction under the test clock: both entries share `occurred_at`.
      await setBookingPayment(tx, { ...base, status: "deposit_paid", amountCents: 5_000 });
      await setBookingPayment(tx, { ...base, status: "paid", amountCents: 18_000 });
      await setBookingPayment(tx, { ...base, status: "partly_refunded", amountCents: 9_000 });
    });
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 9_000,
    });
    const events = await listBookingPaymentEvents(db, shop.id, entry.booking.id);
    expect(events.map((event) => event.status)).toEqual([
      "partly_refunded",
      "paid",
      "deposit_paid",
    ]);
  });

  it("keeps the time of the real transition through a replay", async () => {
    const { db, shop, entry } = await paymentContext();
    const write = () =>
      setBookingPayment(db, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        amountCents: 18_000,
        provider: "stripe",
        providerRef: "cs_time",
        operation: "checkout_settled",
      });
    const first = await write();
    advanceClock(60_000);
    const replay = await write();
    expect(replay?.updatedAt).toEqual(first?.updatedAt);
    expect((await getBookingPayment(db, shop.id, entry.booking.id))?.updatedAt).toEqual(
      first?.updatedAt,
    );
  });

  it("appends when the same mark is made by a different staffer", async () => {
    const { db, shop, entry } = await paymentContext();
    const mark = (recordedByPersonId: string | null) =>
      setBookingPayment(db, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
        amountCents: 12_000,
        method: "cash",
        recordedByPersonId,
      });
    await mark(entry.person.id);
    await mark(null);
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      recordedByPersonId: null,
    });
    expect(await listBookingPaymentEvents(db, shop.id, entry.booking.id)).toHaveLength(2);
  });

  it("returns the state it wrote, matching what the fold reads back", async () => {
    const { db, shop, entry } = await paymentContext();
    const written = await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "waived",
      currency: "usd" as const,
      note: "comped by the owner",
    });
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toEqual(written);
  });

  it("writes nothing for another shop's booking", async () => {
    const { db, entry } = await paymentContext();
    const other = crypto.randomUUID();
    expect(
      await setBookingPayment(db, {
        shopId: other,
        bookingId: entry.booking.id,
        status: "paid",
        currency: "usd" as const,
      }),
    ).toBeNull();
    expect(await listBookingPaymentEvents(db, other, entry.booking.id)).toEqual([]);
  });
});
