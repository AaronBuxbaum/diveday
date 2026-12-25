import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  markCheckoutPaidBySessionId,
  markCheckoutPaymentFailedBySessionId,
  recheckCollectionReview,
  recordCheckoutStripeCustomer,
  refreshCheckoutFromStripe,
  startBookingCheckout,
} from "./checkouts";
import { checkoutContextFor, retrieved, startInput } from "./checkouts.test-support";
import { getBookingPayment } from "./payments";

const ctx = fileScopedShopContext();
const checkoutContext = checkoutContextFor(ctx);

describe("refreshCheckoutFromStripe", () => {
  async function pendingCheckout({ fresh = false } = {}) {
    const context = await checkoutContext({ fresh });
    const start = await startBookingCheckout(
      context.db,
      startInput(context.shop.id, context.reef.id, context.bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    return { ...context, checkout: start.checkout };
  }

  it("marks paid only from Stripe's API answer, never the return URL", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckout();
    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({ stripeStatus: "complete", paymentStatus: "paid" });
        },
      }),
    );
    expect(refreshed?.status).toBe("completed");
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.status).toBe("paid");
  });

  it("records the settled total the direct API read already carries", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckout();
    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({
            stripeStatus: "complete",
            paymentStatus: "paid",
            amountTotalCents: 30_000,
          });
        },
      }),
    );
    // The webhook-less fallback must land on the same money the webhook would.
    expect(refreshed?.settledTotalCents).toBe(30_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(15_000);
  });

  it("records the Customer id the direct read carries, paid or not", async () => {
    // The webhook-less path must learn the same fact the webhook does, or a
    // diver whose settlement never produced a delivery is erased with a
    // `cus_...` nobody knows about.
    const paid = await pendingCheckout();
    await refreshCheckoutFromStripe(
      paid.db,
      paid.shop.id,
      paid.checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({
            stripeStatus: "complete",
            paymentStatus: "paid",
            stripeCustomerId: "cus_refreshed",
          });
        },
      }),
    );
    const [paidRow] = await paid.db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, paid.checkout.id));
    expect(paidRow?.stripeCustomerId).toBe("cus_refreshed");

    // Recorded before the status branch, so an expiring session still leaves
    // the pointer behind rather than taking it to the grave.
    // A second party for the same trip: its own database, or the first party's
    // divers are already booked.
    const expiring = await pendingCheckout({ fresh: true });
    await refreshCheckoutFromStripe(
      expiring.db,
      expiring.shop.id,
      expiring.checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({
            stripeStatus: "expired",
            paymentStatus: "unpaid",
            stripeCustomerId: "cus_expired_session",
          });
        },
      }),
    );
    const [expiredRow] = await expiring.db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, expiring.checkout.id));
    expect(expiredRow?.status).toBe("expired");
    expect(expiredRow?.stripeCustomerId).toBe("cus_expired_session");
  });

  it("leaves a still-open unpaid session pending", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckout();
    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({ stripeStatus: "open", paymentStatus: "unpaid" });
        },
      }),
    );
    expect(refreshed?.status).toBe("pending");
    expect(await getBookingPayment(db, shop.id, bookingIds[0])).toBeNull();
  });

  it("marks an expired session expired without touching payments", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckout();
    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return retrieved({ stripeStatus: "expired", paymentStatus: "unpaid" });
        },
      }),
    );
    expect(refreshed?.status).toBe("expired");
    expect(await getBookingPayment(db, shop.id, bookingIds[0])).toBeNull();
  });

  it("keeps current state when Stripe is unreachable, and is tenant-scoped", async () => {
    const { db, shop, checkout } = await pendingCheckout();
    const refreshed = await refreshCheckoutFromStripe(db, shop.id, checkout.id, fakeCheckout());
    expect(refreshed?.status).toBe("pending");
    expect(await refreshCheckoutFromStripe(db, crypto.randomUUID(), checkout.id)).toBeNull();
  });

  it("does not call Stripe again for a settled checkout", async () => {
    const { db, shop, checkout } = await pendingCheckout();
    await markCheckoutPaidBySessionId(db, { stripeSessionId: checkout.stripeSessionId });
    let calls = 0;
    const refreshed = await refreshCheckoutFromStripe(
      db,
      shop.id,
      checkout.id,
      fakeCheckout({
        async retrieveCheckoutSession() {
          calls += 1;
          return { status: "failed" };
        },
      }),
    );
    expect(refreshed?.status).toBe("completed");
    expect(calls).toBe(0);
  });

  it("a webhook completion arriving after a manual staff payment mark stays consistent", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckout();
    // Staff marked cash "paid" at the counter before the webhook landed.
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: bookingIds[0],
      status: "paid",
      currency: "usd",
      note: "cash at counter",
    });
    await markCheckoutPaidBySessionId(db, { stripeSessionId: checkout.stripeSessionId });
    const payment = await getBookingPayment(db, shop.id, bookingIds[0]);
    expect(payment?.status).toBe("paid");
  });
});

/**
 * PAY-L1. `checkout.session.async_payment_failed` was unhandled: a
 * delayed-notification payment method emits `checkout.session.completed` with
 * `payment_status: "unpaid"` (which settles nothing on purpose), then, when
 * the money never arrives, the failure event — which nothing listened for. The
 * row sat `pending` forever, still offering a dead recovery link.
 */
describe("markCheckoutPaymentFailedBySessionId", () => {
  async function pendingCheckoutFor(bookingCount = 1) {
    const context = await checkoutContext();
    const bookingIds = context.bookingIds.slice(0, bookingCount);
    const start = await startBookingCheckout(
      context.db,
      startInput(context.shop.id, context.reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    return { ...context, bookingIds, checkout: start.checkout };
  }

  async function checkoutRow(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    checkoutId: string,
  ) {
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    return row ?? null;
  }

  it("releases the pending state and records why, leaving payments untouched", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckoutFor();
    const failed = await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId);
    expect(failed?.status).toBe("expired");
    expect(failed?.asyncPaymentFailedAt).toBeInstanceOf(Date);
    // Nothing was ever captured, so nothing is released on the payment side —
    // and writing "unpaid" is the one thing that could regress a booking a
    // human had since marked paid or waived.
    expect(await getBookingPayment(db, shop.id, bookingIds[0])).toBeNull();
  });

  it("is idempotent: a redelivered failure matches nothing the second time", async () => {
    const { db, checkout } = await pendingCheckoutFor();
    const first = await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId);
    const second = await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId);
    expect(first?.status).toBe("expired");
    expect(second).toBeNull();
    // The first failure's timestamp is not rewritten by the replay.
    const row = await checkoutRow(db, checkout.id);
    expect(row?.asyncPaymentFailedAt).toEqual(first?.asyncPaymentFailedAt);
  });

  // The adversarial ordering: Stripe reports the payment settled, then a
  // stale/duplicate failure event lands. It must never demote settled money.
  it("never demotes a checkout Stripe already reported paid", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckoutFor();
    await markCheckoutPaidBySessionId(db, { stripeSessionId: checkout.stripeSessionId });

    expect(await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId)).toBeNull();
    const row = await checkoutRow(db, checkout.id);
    expect(row?.status).toBe("completed");
    expect(row?.asyncPaymentFailedAt).toBeNull();
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.status).toBe("paid");
  });

  // …and the reverse ordering: a failure arrives first, then a completion. The
  // existing disqualification check in markCheckoutPaidBySessionId must refuse
  // to resurrect it, exactly as it does for a locally-expired session.
  it("a completion arriving after a recorded failure cannot resurrect the checkout", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckoutFor();
    await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId);

    expect(
      await markCheckoutPaidBySessionId(db, { stripeSessionId: checkout.stripeSessionId }),
    ).toBeNull();
    const row = await checkoutRow(db, checkout.id);
    expect(row?.status).toBe("expired");
    expect(row?.completedAt).toBeNull();
    expect(await getBookingPayment(db, shop.id, bookingIds[0])).toBeNull();
  });

  it("refuses a failure whose event belongs to a different connected account", async () => {
    const { db, checkout } = await pendingCheckoutFor();
    expect(
      await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId, "acct_someone_else"),
    ).toBeNull();
    expect((await checkoutRow(db, checkout.id))?.status).toBe("pending");

    expect(
      await markCheckoutPaymentFailedBySessionId(
        db,
        checkout.stripeSessionId,
        checkout.stripeAccountId,
      ),
    ).not.toBeNull();
  });

  it("ignores an unknown session id", async () => {
    const { db } = await checkoutContext();
    expect(await markCheckoutPaymentFailedBySessionId(db, "cs_unknown")).toBeNull();
  });

  // A failed async payment means the party's seats stay unpaid — the whole
  // party, not just the submitter. Nothing may be attributed to any of them.
  it("leaves every booking of a party checkout unpaid", async () => {
    const { db, shop, bookingIds, checkout } = await pendingCheckoutFor(2);
    await markCheckoutPaymentFailedBySessionId(db, checkout.stripeSessionId);
    for (const bookingId of bookingIds) {
      expect(await getBookingPayment(db, shop.id, bookingId)).toBeNull();
    }
  });
});

// A booking checkout's Stripe Customer was never recorded, so
// diver erasure had nothing to raise an obligation against. Write-once, per
// connected account, and silent when Stripe created no Customer at all.
describe("recordCheckoutStripeCustomer", () => {
  async function pendingCheckout() {
    const context = await checkoutContext();
    const start = await startBookingCheckout(
      context.db,
      startInput(context.shop.id, context.reef.id, context.bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    return { ...context, checkout: start.checkout };
  }

  async function customerIdOf(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    checkoutId: string,
  ) {
    const [row] = await db
      .select({ stripeCustomerId: checkoutsOfEitherPurpose.stripeCustomerId })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    return row?.stripeCustomerId ?? null;
  }

  it("records the Customer id once and ignores a replayed event", async () => {
    const { db, checkout } = await pendingCheckout();
    expect(await customerIdOf(db, checkout.id)).toBeNull();

    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: checkout.stripeSessionId,
        stripeCustomerId: "cus_party",
      }),
    ).toBe(true);
    expect(await customerIdOf(db, checkout.id)).toBe("cus_party");

    // Stripe's webhooks are at-least-once, so the second delivery of the same
    // session must move nothing and must not overwrite the first id.
    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: checkout.stripeSessionId,
        stripeCustomerId: "cus_second_delivery",
      }),
    ).toBe(false);
    expect(await customerIdOf(db, checkout.id)).toBe("cus_party");
  });

  it("refuses a connected account that is not this checkout's", async () => {
    const { db, checkout } = await pendingCheckout();
    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: checkout.stripeSessionId,
        stripeCustomerId: "cus_evil",
        expectedAccountId: "acct_someone_else",
      }),
    ).toBe(false);
    expect(await customerIdOf(db, checkout.id)).toBeNull();

    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: checkout.stripeSessionId,
        stripeCustomerId: "cus_party",
        expectedAccountId: checkout.stripeAccountId,
      }),
    ).toBe(true);
  });

  it("moves nothing for an unknown session id", async () => {
    const { db } = await checkoutContext();
    expect(
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: "cs_unknown",
        stripeCustomerId: "cus_nobody",
      }),
    ).toBe(false);
  });
});

describe("recheckCollectionReview", () => {
  it("lifts a held checkout only once Stripe reads as settled", async () => {
    const context = await checkoutContext({ fresh: true });
    const { db, shop } = context;
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, context.reef.id, context.bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    const { id, stripeSessionId, totalCents } = start.checkout;
    const taxWithNoTotal = { settledTotalCents: null, settledTaxCents: totalCents + 1 };
    await markCheckoutPaidBySessionId(db, { stripeSessionId, ...taxWithNoTotal });
    const held = async () =>
      (
        await db.select().from(checkoutsOfEitherPurpose).where(eq(checkoutsOfEitherPurpose.id, id))
      )[0]?.collectionNeedsReview;
    const recheck = (session: Parameters<typeof retrieved>[0]) =>
      recheckCollectionReview(
        db,
        shop.id,
        "usd",
        fakeCheckout({ retrieveCheckoutSession: async () => retrieved(session) }),
      );
    expect(await held()).toBe(true);

    expect(await recheck({ stripeStatus: "open", paymentStatus: "unpaid" })).toBe(1);
    expect(await held()).toBe(true);

    expect(await recheck({ stripeStatus: "complete", paymentStatus: "paid" })).toBe(1);
    expect(await held()).toBe(true);

    expect(
      await recheck({
        stripeStatus: "complete",
        paymentStatus: "paid",
        amountTotalCents: totalCents,
        taxAmountCents: 0,
      }),
    ).toBe(0);
    expect(await held()).toBe(false);
  });

  it("lifts a clamped total only when Stripe comes back to that same total", async () => {
    const context = await checkoutContext({ fresh: true });
    const { db, shop } = context;
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, context.reef.id, context.bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    const { id, stripeSessionId, totalCents } = start.checkout;
    await markCheckoutPaidBySessionId(db, { stripeSessionId, settledTotalCents: totalCents + 1 });
    const checkout = async () =>
      (
        await db.select().from(checkoutsOfEitherPurpose).where(eq(checkoutsOfEitherPurpose.id, id))
      )[0];
    const recheck = (amountTotalCents: number) =>
      recheckCollectionReview(
        db,
        shop.id,
        "usd",
        fakeCheckout({
          retrieveCheckoutSession: async () =>
            retrieved({
              stripeStatus: "complete",
              paymentStatus: "paid",
              amountTotalCents,
              taxAmountCents: 0,
            }),
        }),
      );
    const held = { settledTotalCents: totalCents, collectionNeedsReview: true };
    expect(await checkout()).toMatchObject(held);

    expect(await recheck(totalCents - 1)).toBe(1);
    expect(await checkout()).toMatchObject(held);

    expect(await recheck(totalCents)).toBe(0);
    expect(await checkout()).toMatchObject({ ...held, collectionNeedsReview: false });
  });
});
