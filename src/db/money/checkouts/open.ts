import type { AppDb } from "@/db/client";
import {
  claimBookingsForCheckout,
  idempotencyKeyFor,
  recordPaymentOperationStripeObject,
  releaseBookingCheckoutClaim,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import type { BookingCheckout } from "@/db/schema";
import { checkoutBookingsOfEitherPurpose, checkoutsOfEitherPurpose } from "@/db/schema";
import type { ShopCurrency } from "@/lib/money/money";
import type { CheckoutProvider, CreateCheckoutSessionRequest } from "@/lib/money/payments/checkout";
import { toEmail } from "@/lib/people/email";
import { firstRow } from "@/lib/platform/must-exist";
import { retireOverlappingPendingCheckouts } from "./reprice";

export type StartCheckoutOutcome =
  | { ok: true; checkout: BookingCheckout; reused: boolean }
  | {
      ok: false;
      reason:
        | "not_connected"
        | "unpriced"
        | "invalid"
        | "checkout_unavailable"
        | "hold_checkout_window"
        | "already_paid"
        /** A capped discount has nothing left; the seats are held, and paying without it works. */
        | "promo_used_up";
    };

/**
 * Claims every seat for this attempt, so a second concurrent start for an overlapping party never also reaches
 * Stripe, then retires the other pending pages over them: two live ones would double-pay. The intent is evidence
 * committed before Stripe is called (CR-005), for reconciliation (`src/db/platform/unfinished.ts`).
 */
export async function claimCheckoutAttempt(
  db: AppDb,
  input: { shopId: string; tripId: string; bookingIds: string[] },
  stillOwed: () => Promise<boolean>,
): Promise<
  { ok: true; intentId: string } | { ok: false; reason: "checkout_unavailable" | "already_paid" }
> {
  const intent = await startPaymentOperation(db, {
    shopId: input.shopId,
    kind: "checkout_session",
    tripId: input.tripId,
  });
  const claimed = await claimBookingsForCheckout(db, {
    shopId: input.shopId,
    bookingIds: input.bookingIds,
    intentId: intent.id,
  });
  if (!claimed) {
    await resolvePaymentOperation(db, intent.id, {
      status: "failed",
      errorMessage: "booking already has an active checkout attempt",
    });
    return { ok: false, reason: "checkout_unavailable" };
  }
  await retireOverlappingPendingCheckouts(db, input.shopId, input.bookingIds);
  if (!(await stillOwed())) {
    await resolvePaymentOperation(db, intent.id, {
      status: "failed",
      errorMessage: "seat paid while the checkout was starting",
    });
    await releaseBookingCheckoutClaim(db, { ...input, intentId: intent.id });
    return { ok: false, reason: "already_paid" };
  }
  return { ok: true, intentId: intent.id };
}

type CheckoutRow = typeof checkoutsOfEitherPurpose.$inferInsert;
type SeatRow = typeof checkoutBookingsOfEitherPurpose.$inferInsert;

/** Opens Stripe's page for a claimed attempt and records what it quotes; the claim is released either way. */
export async function openCheckoutPage(
  db: AppDb,
  checkout: CheckoutProvider,
  attempt: {
    intentId: string;
    session: Omit<CreateCheckoutSessionRequest, "idempotencyKey"> & { currency: ShopCurrency };
    quote: Pick<
      CheckoutRow,
      | "shopId"
      | "amountPerDiverCents"
      | "totalCents"
      | "passThroughCents"
      | "isDeposit"
      | "dealId"
      | "promoCode"
      | "appliedDiscountPercent"
      | "appliedDiscountCents"
      | "discountOffCents"
    > & { tripId: string };
    seats: Pick<SeatRow, "bookingId" | "tripCents" | "gearCents" | "passThroughCents">[];
  },
): Promise<StartCheckoutOutcome> {
  const { intentId, session: request, quote, seats } = attempt;
  try {
    const session = await checkout.createCheckoutSession({
      ...request,
      // Deterministic per-attempt key: a retry of this same intent (a lost
      // response, a redeployed process) converges on the one session Stripe
      // already created instead of minting a second one (CR-005).
      idempotencyKey: idempotencyKeyFor(intentId),
    });
    if (session.status !== "created") {
      await resolvePaymentOperation(db, intentId, {
        status: "failed",
        errorMessage: session.status,
      });
      return { ok: false, reason: "checkout_unavailable" };
    }
    // Committed once Stripe confirms the session, before the local insert (CR-005).
    await recordPaymentOperationStripeObject(db, intentId, session.stripeSessionId);

    const created = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(checkoutsOfEitherPurpose)
        .values({
          ...quote,
          stripeAccountId: request.stripeAccountId,
          stripeSessionId: session.stripeSessionId,
          checkoutUrl: session.checkoutUrl,
          customerEmail: toEmail(request.customerEmail),
          // Snapshotted: a later currency switch never reinterprets this (ADR 20260731-shop-currency).
          currency: request.currency,
          taxEnabled: request.taxEnabled,
          taxInclusive: request.taxInclusive,
          // Provisional until the paid session reports tax.
          taxCents: null,
          expiresAt: session.expiresAt,
        })
        .returning();
      const row = firstRow(inserted, "the checkout just inserted");
      await tx
        .insert(checkoutBookingsOfEitherPurpose)
        .values(seats.map((seat) => ({ ...seat, shopId: quote.shopId, checkoutId: row.id })));
      return row;
    });
    await resolvePaymentOperation(db, intentId, { status: "succeeded" });

    return { ok: true, checkout: created, reused: false };
  } finally {
    await releaseBookingCheckoutClaim(db, {
      shopId: quote.shopId,
      bookingIds: seats.map((seat) => seat.bookingId),
      intentId,
    });
  }
}
