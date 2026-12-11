import { and, desc, eq, getViewSelectedFields, gte } from "drizzle-orm";
import { bookingAddress } from "@/db/bookings/booking-address";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import {
  type BookingCheckout,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingRemoved,
  paymentOperationIntents,
  peopleWithRemoved,
  shops,
  tipCheckouts,
} from "@/db/schema";
import {
  approxMajorUnitsPerUsd,
  majorToMinor,
  type ShopCurrency,
  toShopCurrency,
} from "@/lib/money/money";
import { type CheckoutProvider, stripeLineDescription } from "@/lib/money/payments/checkout";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";
import {
  idempotencyKeyFor,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
  startPaymentOperation,
} from "./payment-operations";
import { canAcceptPayments, getShopCurrency, getShopStripeAccount } from "./stripe-accounts";
import { checkoutProviderFromEnvironment } from "./stripe-providers";

export type StartTipInput = {
  bookingId: string;
  /** An integer count of the shop currency's minor unit — see `tipBoundsCents`. */
  amountCents: number;
  successUrl: string;
  cancelUrl: string;
  /**
   * The words for the single line on the hosted Stripe page, composed by the
   * caller from the diver's message bundle — this layer returns codes, not
   * sentences (docs ADR 20260731-domain-layer-copy-leaks). Unlike a booking
   * checkout there is no branch to describe, so a finished string is the
   * simplest honest shape.
   */
  lineDescription: string;
};

export type StartTipOutcome =
  | { ok: true; checkoutUrl: string }
  | {
      ok: false;
      reason:
        | "not_connected"
        | "invalid_amount"
        | "invalid_booking"
        | "checkout_unavailable"
        | "tips_off";
    };

/**
 * The tip range in *major* units of a US-dollar-sized currency: generous enough
 * for a real gratitude tip, bounded against a mistyped or abusive amount.
 * `tipBoundsCents` turns these into the shop currency's own minor units.
 */
const MIN_TIP_MAJOR = 1;
const MAX_TIP_MAJOR = 500;

/**
 * The tip range in this currency's own minor units. Two conversions, both from
 * `src/lib/money/money.ts` and neither a literal 100: the coarse scale above puts the
 * bound at a comparable *value*, and `majorToMinor` puts it in the unit the
 * column and Stripe both use — so a zero-decimal currency is never divided or
 * multiplied by a hundred it doesn't have (docs ADR 20260731-shop-currency).
 */
export function tipBoundsCents(currency: string): { minCents: number; maxCents: number } {
  const scale = approxMajorUnitsPerUsd(currency);
  return {
    minCents: majorToMinor(MIN_TIP_MAJOR * scale, currency),
    maxCents: majorToMinor(MAX_TIP_MAJOR * scale, currency),
  };
}

/** The suggested tip buttons, in a US-dollar-sized currency's major units. */
const TIP_PRESETS_MAJOR = [5, 10, 20];

/**
 * The recap page's suggested tip amounts, in this currency's major units.
 *
 * Shares `approxMajorUnitsPerUsd` with `tipBoundsCents` on purpose, and
 * that is the whole point of it living here rather than in the page: a flat
 * `[5, 10, 20]` sits *below* the scaled minimum in thirteen of the twenty-one
 * supported currencies, so an Indonesian shop's diver was shown three tip
 * buttons and every one of them bounced with a range error
 * (security-reviewer finding). Presets and bounds now cannot drift apart.
 */
export function tipPresetsMajor(currency: string): number[] {
  const scale = approxMajorUnitsPerUsd(currency);
  return TIP_PRESETS_MAJOR.map((amount) => amount * scale);
}

/**
 * The currency a tip for this booking will be charged in — the *shop's*
 * currency, resolved through the booking exactly the way `startTipCheckout`
 * resolves it, so the recap action can bound and convert the diver's typed
 * amount against the same value this function will re-check it against. Null
 * when the booking doesn't exist.
 *
 * Exported because the recap action must turn a typed major-unit amount into
 * minor units before it has anything else to go on, and the currency is the
 * only thing that decides how (docs ADR 20260731-shop-currency). Never take
 * this from a form field: it decides what a diver is charged.
 */
export async function getTipCurrencyForBooking(
  db: DbExecutor,
  bookingId: string,
): Promise<ShopCurrency | null> {
  const [row] = await db
    .select({ currency: shops.currency })
    .from(bookings)
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  return row ? toShopCurrency(row.currency) : null;
}

/**
 * Hand the diver a hosted Stripe Checkout for a post-trip tip on the shop's
 * connected account — the same merchant-of-record model bookings use, a full
 * 100% to the shop (no platform fee, no crew-level split; docs ADR
 * 20260726-post-trip-tipping). A separate table/flow from `startBookingCheckout`
 * on purpose: a tip never touches the booking-payment gate.
 *
 * `shopId` is deliberately not a caller-supplied input — the recap flow's
 * only credential is a signed token that resolves to a `bookingId`
 * (`openRecapLink`), so shop identity is derived from that booking here,
 * the same "never trust a client-supplied tenant id" rule the booking
 * capability system already follows.
 */
export async function startTipCheckout(
  db: AppDb,
  input: StartTipInput,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<StartTipOutcome> {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      tripId: bookings.tripId,
      email: bookingAddress(peopleWithRemoved),
      status: bookings.status,
      tipsEnabled: shops.tipsEnabled,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(eq(bookings.id, input.bookingId))
    .limit(1);
  // A no-show never dived — no tip is owed for a crew that didn't take them
  // out. Checked here too, not just at the recap page's canTip gate, so a
  // replayed or hand-crafted request against this endpoint can't tip a
  // no-show either.
  if (!row?.email || row.status === "cancelled" || row.status === "no_show") {
    return { ok: false, reason: "invalid_booking" };
  }
  // A shop that switched tips off takes none, whatever an old recap page
  // still offers (ADR 20261005-optional-shop-features).
  if (!row.tipsEnabled) return { ok: false, reason: "tips_off" };
  const customerEmail = row.email;

  const account = await getShopStripeAccount(db, row.shopId);
  if (!canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const stripeAccountId = (account as NonNullable<typeof account>).stripeAccountId;
  // The shop's own declared currency, not the connected account's
  // `default_currency` and not a hardcoded "usd":
  // one source of truth for every amount this shop charges, so a tip is
  // quoted in the same currency as the trip the diver just paid for
  // (docs ADR 20260731-shop-currency). The account's reported currency stays
  // advisory and surfaces as a settings warning (`stripeCurrencyMismatch`).
  const currency = await getShopCurrency(db, row.shopId);
  // Bounds in this currency's own minor units: nothing on this path multiplies or
  // divides by a literal 100, so a ¥ tip is bounded in whole yen and a $ tip
  // in cents, both meaning roughly the same amount of money.
  const { minCents, maxCents } = tipBoundsCents(currency);
  if (
    !Number.isInteger(input.amountCents) ||
    input.amountCents < minCents ||
    input.amountCents > maxCents
  ) {
    return { ok: false, reason: "invalid_amount" };
  }

  const claim = await claimTipAttempt(db, row.shopId, input.bookingId);
  if (!("intentId" in claim)) return claim;
  const { intentId } = claim;

  const session = await checkout
    .createCheckoutSession({
      stripeAccountId,
      currency,
      lineItems: [
        {
          description: stripeLineDescription(input.lineDescription),
          unitAmountCents: input.amountCents,
          quantity: 1,
        },
      ],
      customerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      idempotencyKey: idempotencyKeyFor(intentId),
    })
    .catch(async (error: unknown) => {
      await resolvePaymentOperation(db, intentId, { status: "failed", errorMessage: "threw" });
      throw error;
    });
  if (session.status !== "created") {
    await resolvePaymentOperation(db, intentId, {
      status: "failed",
      errorMessage: session.status,
    });
    return { ok: false, reason: "checkout_unavailable" };
  }
  await recordPaymentOperationStripeObject(db, intentId, session.stripeSessionId);

  const created = await db.transaction(async (tx) => {
    const [tip] = await tx
      .insert(checkoutsOfEitherPurpose)
      .values({
        shopId: row.shopId,
        tripId: row.tripId,
        purpose: "tip",
        stripeAccountId,
        stripeSessionId: session.stripeSessionId,
        checkoutUrl: session.checkoutUrl,
        currency,
        amountPerDiverCents: input.amountCents,
        totalCents: input.amountCents,
        expiresAt: session.expiresAt,
      })
      .returning();
    if (!tip) throw new Error("startTipCheckout: insert returned no row");
    await tx
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: row.shopId, checkoutId: tip.id, bookingId: input.bookingId });
    return tip;
  });
  await resolvePaymentOperation(db, intentId, { status: "succeeded" });
  if (!created.checkoutUrl) return { ok: false, reason: "checkout_unavailable" };
  return { ok: true, checkoutUrl: created.checkoutUrl };
}

async function claimTipAttempt(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<StartTipOutcome | { intentId: string }> {
  return db.transaction(async (tx) => {
    await boundLockWaits(tx);
    const [locked] = await lockSeatRows(
      tx.select({ status: bookings.status }).from(bookings).where(eq(bookings.id, bookingId)),
    );
    if (!locked || locked.status === "cancelled" || locked.status === "no_show") {
      return { ok: false, reason: "invalid_booking" };
    }

    const existing = await getLatestTipForBooking(tx, shopId, bookingId);
    if (existing?.status === "pending" && existing.checkoutUrl && existing.expiresAt > nowDate()) {
      return { ok: true, checkoutUrl: existing.checkoutUrl };
    }
    if (await tipAttemptAtStripe(tx, bookingId)) {
      return { ok: false, reason: "checkout_unavailable" };
    }

    const intent = await startPaymentOperation(tx, {
      shopId,
      kind: "checkout_session",
      bookingId,
    });
    return { intentId: intent.id };
  });
}

async function tipAttemptAtStripe(db: DbExecutor, bookingId: string): Promise<boolean> {
  const staleBefore = new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS);
  const [live] = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.kind, "checkout_session"),
        eq(paymentOperationIntents.bookingId, bookingId),
        eq(paymentOperationIntents.status, "started"),
        gte(paymentOperationIntents.startedAt, staleBefore),
      ),
    )
    .limit(1);
  return live !== undefined;
}

/**
 * The most recent tip for this booking, or null: drives the recap page's tip
 * panel. Its lifecycle is a checkout's (`markCheckoutPaidBySessionId`,
 * `markCheckoutExpiredBySessionId`, `refreshCheckoutFromStripe`), which settle a
 * tip without touching the seat.
 */
export async function getLatestTipForBooking(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select({ tip: getViewSelectedFields(tipCheckouts) })
    .from(tipCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, tipCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    )
    .where(eq(tipCheckouts.shopId, shopId))
    // diveday:allow-time-id-order: picks the one newest tip; nobody is shown a list.
    .orderBy(desc(tipCheckouts.createdAt), desc(tipCheckouts.id))
    .limit(1);
  return row?.tip ?? null;
}

/** A tip as the demo seeds write one: never handed to Stripe. */
export type SeedTip = {
  shopId: string;
  bookingId: string;
  tripId: string;
  status: "pending" | "completed" | "expired";
  stripeAccountId: string;
  stripeSessionId: string;
  checkoutUrl: string | null;
  currency: string;
  amountCents: number;
  expiresAt: Date;
  completedAt: Date | null;
  createdAt: Date;
};

/**
 * Write demo tips, each a tip-purpose checkout with its one booking link. The
 * seeds' only door to a tip: nothing here contacts a provider, enqueues an
 * integration event or touches the booking-payment gate.
 */
export async function recordSeedTips(db: DbExecutor, tips: SeedTip[]): Promise<void> {
  if (tips.length === 0) return;
  const created = await db
    .insert(checkoutsOfEitherPurpose)
    .values(
      tips.map((tip) => ({
        shopId: tip.shopId,
        tripId: tip.tripId,
        purpose: "tip" as const,
        status: tip.status,
        stripeAccountId: tip.stripeAccountId,
        stripeSessionId: tip.stripeSessionId,
        checkoutUrl: tip.checkoutUrl,
        currency: tip.currency,
        amountPerDiverCents: tip.amountCents,
        totalCents: tip.amountCents,
        settledTotalCents: tip.status === "completed" ? tip.amountCents : null,
        expiresAt: tip.expiresAt,
        completedAt: tip.completedAt,
        createdAt: tip.createdAt,
      })),
    )
    .returning({
      id: checkoutsOfEitherPurpose.id,
      stripeSessionId: checkoutsOfEitherPurpose.stripeSessionId,
    });
  const bySession = new Map(tips.map((tip) => [tip.stripeSessionId, tip]));
  await db.insert(checkoutBookingsOfEitherPurpose).values(
    created.flatMap(({ id, stripeSessionId }) => {
      const tip = bySession.get(stripeSessionId);
      return tip ? [{ shopId: tip.shopId, checkoutId: id, bookingId: tip.bookingId }] : [];
    }),
  );
}
