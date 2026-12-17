import { and, eq, getViewSelectedFields, gt, inArray, isNull, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { countConsumedEntitlementsForBookings } from "@/db/money/dive-packages";
import {
  claimBookingsForCheckout,
  idempotencyKeyFor,
  recordPaymentOperationStripeObject,
  releaseBookingCheckoutClaim,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { reserveDiscountUse } from "@/db/money/promo-caps";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTaxEnabled,
} from "@/db/money/stripe-accounts";
import {
  checkoutProviderFromEnvironment,
  promotionProviderFromEnvironment,
} from "@/db/money/stripe-providers";
import type { BookingCheckout } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  courses,
  trips,
} from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { seatHeld } from "@/db/trips/trips-queries";
import { groupHoldCheckoutDeadline } from "@/lib/bookings/group-holds";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { checkoutCharge, seatCheckoutCharge } from "@/lib/money/deposits";
import { parsePassThroughFee, passThroughTotalCents } from "@/lib/money/pass-through-fee";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import { type CheckoutProvider, stripeLineDescription } from "@/lib/money/payments/checkout";
import type { PromotionProvider } from "@/lib/money/payments/promotions";
import { discountOffCents, type PromoDiscount, promoDiscountOf } from "@/lib/money/promo-codes";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { latestCheckoutForBookingIds } from "./reads";
import {
  CAPPED_SESSION_LIFETIME_MS,
  checkoutCoversExactly,
  hasPageFor,
  retireOverlappingPendingCheckouts,
  retireStaleCheckout,
  stillQuotesCurrentCharge,
} from "./reprice";

export type StartCheckoutInput = {
  shopId: string;
  tripId: string;
  bookingIds: string[];
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
  /** Priced rental gear per booking (ADR 20260801-checkout-upsells-rental-gear): own lines, always in full; strays dropped. */
  gearLines?: Array<{ bookingId: string; description: string; amountCents: number }>;
  /** A resolved, scope-checked Stripe `PromotionCode` id, never diver-typed; fresh attempts only (ADRs 20260727-last-minute-fill-promos, 20260729-shop-promo-codes). */
  promotionCode?: string;
  /** The shop-wide promo behind `promotionCode`, snapshotted on the checkout. */
  shopPromo?: CheckoutPromo;
  /** The trip deal behind `promotionCode` (one or the other), snapshotted so a completion can tell discounted sessions (PAY-M3). */
  tripPromo?: CheckoutPromo;
  /**
   * The Stripe line's words, as a callback (ADR 20260731-domain-layer-copy-leaks): only this function knows deposit vs
   * fare and the title. Composed once in the diver's language and never re-translated.
   */
  describeLine: (parts: {
    isDeposit: boolean;
    tripTitle: string;
    /** Whose seat the line is for (ADR 20261007-participant-types). */
    participantType?: ParticipantType;
  }) => string;
};

/** One promotion: a percent or a fixed minor-unit amount, exactly one. */
export type CheckoutPromo = {
  id: string;
  code: string;
  discountPercent?: number | null;
  discountAmountCents?: number | null;
};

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

async function checkoutSeats(
  db: AppDb,
  input: Pick<StartCheckoutInput, "shopId" | "tripId" | "bookingIds">,
) {
  return db
    .select({
      id: bookings.id,
      participantType: bookings.participantType,
      groupHoldUntil: bookings.groupHoldUntil,
    })
    .from(bookings)
    .where(
      and(
        inArray(bookings.id, input.bookingIds),
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        // Only a seat the diver still holds is charged: a released one (turned
        // away, not here) may already be resold (layer 3 review, dde-2 #1).
        seatHeld,
        or(isNull(bookings.groupHoldUntil), gt(bookings.groupHoldUntil, nowDate())),
      ),
    );
}

/**
 * Hosted Stripe Checkout for committed seats (ADR 20260721-checkout-at-booking): a failure only degrades to
 * pay-later. Fails closed on ambiguity; reuses an open checkout covering these bookings.
 */
export async function startBookingCheckout(
  db: AppDb,
  input: StartCheckoutInput,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
  promotions: PromotionProvider = promotionProviderFromEnvironment(),
): Promise<StartCheckoutOutcome> {
  if (input.bookingIds.length === 0) return { ok: false, reason: "invalid" };

  const account = await getShopStripeAccount(db, input.shopId);
  if (!canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const stripeAccountId = (account as NonNullable<typeof account>).stripeAccountId;

  const [tripRow] = await db
    .select({ trip: getViewSelectedFields(trips), course: courses })
    .from(trips)
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!tripRow || tripRow.trip.isRehearsal) return { ok: false, reason: "invalid" };
  const shop = await getShopById(db, input.shopId);
  const passThroughFee = parsePassThroughFee(shop?.passThroughFee);
  const bookingRows = await checkoutSeats(db, input);
  if (bookingRows.length !== input.bookingIds.length) return { ok: false, reason: "invalid" };
  const holdExpiresAt = groupHoldCheckoutDeadline(
    bookingRows.map((seat) => seat.groupHoldUntil),
    nowDate(),
  );

  // Each seat is charged for what it is (ADR 20261007-participant-types): a
  // diver the trip's own fare, a snorkeler or a rider their own price. A seat
  // whose type this departure names no price for is charged nothing here.
  const NO_CHARGE = { amountCents: 0, isDeposit: false, balanceDueCents: 0 } as const;
  const seatCharges = new Map(
    bookingRows.map((row) => [
      row.id,
      seatCheckoutCharge(tripRow.trip, tripRow.course, row.participantType),
    ]),
  );
  const anySeatPriced = [...seatCharges.values()].some((c) => c !== null);
  // A zero-priced trip can still have a real third-party fee to collect. In
  // that case the fee is the checkout's only line; a truly free, fee-free
  // booking still falls back to the ordinary no-payment flow.
  if (!anySeatPriced && !passThroughFee) return { ok: false, reason: "unpriced" };
  // `amount_per_diver_cents` stays the diver charge (or the first priced seat's); each seat's figure is on its row.
  const charge =
    checkoutCharge(tripRow.trip, tripRow.course) ??
    [...seatCharges.values()].find((c) => c !== null) ??
    NO_CHARGE;
  const amountPerDiverCents = charge.amountCents;
  // The shop's currency (ADR 20260731-shop-currency), minor units straight to Stripe.
  const currency = await getShopCurrency(db, input.shopId);
  const taxEnabled = await getShopTaxEnabled(db, input.shopId);

  const consumedByBooking = await countConsumedEntitlementsForBookings(
    db,
    input.shopId,
    input.bookingIds,
  );
  const tripCentsByBooking = new Map(
    bookingRows.map((row) => {
      const seatCharge = seatCharges.get(row.id) ?? NO_CHARGE;
      // Only a diver's seat ever consumes a prepaid dive (`settlePackageCoverage`).
      const consumed = consumedByBooking.get(row.id) ?? 0;
      const uncovered = Math.max(0, tripRow.trip.plannedDives - consumed);
      const tripCents = Math.ceil((seatCharge.amountCents * uncovered) / tripRow.trip.plannedDives);
      return [row.id, tripCents] as const;
    }),
  );

  // Never charge a seat already paid or partly refunded: this boundary asks for itself.
  const settledRows = await db
    .select({ id: bookingPayments.bookingId })
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, input.shopId),
        inArray(bookingPayments.bookingId, input.bookingIds),
        inArray(bookingPayments.status, [...capturedPaymentStatuses, "waived"]),
      ),
    )
    .limit(1);
  if (settledRows.length > 0) return { ok: false, reason: "already_paid" };

  // Never trust a gear line for a booking outside this exact party, or a
  // non-positive amount — the caller composes these from a diver's own
  // checkbox selections, but this is the boundary that actually charges money.
  const validBookingIds = new Set(input.bookingIds);
  const gearLines = (input.gearLines ?? []).filter(
    (line) => validBookingIds.has(line.bookingId) && line.amountCents > 0,
  );
  const gearCentsByBooking = new Map(gearLines.map((line) => [line.bookingId, line.amountCents]));
  const gearTotalCents = gearLines.reduce((sum, line) => sum + line.amountCents, 0);

  // The promo actually applied, gated on `promotionCode` (PAY-M3); trip deal first; a check keeps them exclusive.
  const resolvedPromo = input.promotionCode
    ? input.tripPromo
      ? ({ source: "trip", ...input.tripPromo } as const)
      : input.shopPromo
        ? ({ source: "shop", ...input.shopPromo } as const)
        : null
    : null;
  const promoDiscount: PromoDiscount | null = resolvedPromo
    ? promoDiscountOf({
        discountPercent: resolvedPromo.discountPercent ?? null,
        discountAmountCents: resolvedPromo.discountAmountCents ?? null,
      })
    : null;
  // A promotion that carries no discount at all applies nothing: it is
  // neither handed to Stripe's arithmetic below nor snapshotted.
  const appliedPromo = resolvedPromo && promoDiscount ? { ...resolvedPromo, promoDiscount } : null;

  const passThroughCents = passThroughTotalCents(passThroughFee, input.bookingIds.length);
  const totalCents =
    [...tripCentsByBooking.values()].reduce((sum, cents) => sum + cents, 0) +
    gearTotalCents +
    passThroughCents;
  if (totalCents === 0) return { ok: false, reason: "already_paid" };
  // Everything but the third-party fee, which no promotion may touch.
  const discountableCents = totalCents - passThroughCents;
  // What this attempt's discount is worth, as the two snapshot columns hold
  // it: a percent as itself, a fixed amount as the minor units it actually
  // takes off — capped at the discountable lines, so it never exceeds them.
  const { appliedDiscountPercent, appliedDiscountCents } = discountSnapshot(
    appliedPromo?.promoDiscount ?? null,
    discountableCents,
  );
  // One Stripe line per (amount, kind of seat, deposit-or-fare): two divers at
  // the same figure share a line, a snorkeler at the same figure does not.
  const tripLines = new Map<
    string,
    { cents: number; participantType: ParticipantType; isDeposit: boolean; quantity: number }
  >();
  for (const row of bookingRows) {
    const cents = tripCentsByBooking.get(row.id) ?? 0;
    if (cents <= 0) continue;
    const isDeposit = (seatCharges.get(row.id) ?? NO_CHARGE).isDeposit;
    const key = `${cents}:${row.participantType}:${isDeposit}`;
    const line = tripLines.get(key);
    if (line) line.quantity += 1;
    else
      tripLines.set(key, { cents, participantType: row.participantType, isDeposit, quantity: 1 });
  }

  const existing = await latestCheckoutForBookingIds(db, input.shopId, input.bookingIds);
  if (
    existing?.status === "pending" &&
    // A pending row without a page is not reusable: erasure nulls `checkout_url`.
    hasPageFor(existing, input.customerEmail) &&
    existing.expiresAt > nowDate() &&
    (await checkoutCoversExactly(db, input.shopId, existing.id, input.bookingIds))
  ) {
    // Reused only at the same figure (PAY-L2): Stripe sessions keep their amounts for life.
    if (
      stillQuotesCurrentCharge(existing, {
        amountPerDiverCents,
        totalCents,
        isDeposit: charge.isDeposit,
        taxEnabled,
        passThroughCents,
        appliedDiscountPercent,
        appliedDiscountCents,
        promoResolved: input.promotionCode !== undefined,
      })
    ) {
      return { ok: true, checkout: existing, reused: true };
    }
    // Retire the stale row first, even if Stripe then fails; `markCheckoutPaidBySessionId` refuses non-`pending` rows.
    await retireStaleCheckout(db, existing);
  }

  if (holdExpiresAt === null) return { ok: false, reason: "hold_checkout_window" };

  // Evidence committed before Stripe is called (CR-005), for reconciliation (`src/db/platform/unfinished.ts`).
  const intent = await startPaymentOperation(db, {
    shopId: input.shopId,
    kind: "checkout_session",
    tripId: input.tripId,
  });

  // Claims every booking in the party for this attempt so a second
  // concurrent start for an overlapping party can never also reach Stripe.
  const claimed = await claimBookingsForCheckout(db, {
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

  // A promotion never discounts the pass-through fee: computed here as a fixed amount over the discountable lines.
  const guardsPassThrough = passThroughCents > 0 && discountableCents > 0;
  // The local ledger owns a capped code's uses on every path: reserve one under the code's lock before Stripe
  // (layer-7 security review).
  let cappedSessionExpiresAt: Date | undefined = holdExpiresAt;
  // Retire other pending pages over these seats, promo or not: two live ones would double-pay.
  await retireOverlappingPendingCheckouts(db, input.shopId, input.bookingIds);
  if (appliedPromo) {
    const now = nowDate();
    const reservation = await reserveDiscountUse(db, {
      shopId: input.shopId,
      source: appliedPromo.source,
      promoId: appliedPromo.id,
      intentId: intent.id,
      now,
    });
    if (reservation === "used_up" || reservation === "not_reserved") {
      await resolvePaymentOperation(db, intent.id, {
        status: "failed",
        errorMessage:
          reservation === "used_up"
            ? "promotion redemption cap reached"
            : "promotion reservation not held",
      });
      await releaseBookingCheckoutClaim(db, input.bookingIds, intent.id);
      return {
        ok: false,
        reason: reservation === "used_up" ? "promo_used_up" : "checkout_unavailable",
      };
    }
    // An abandoned page holds a capped code's use until it expires, so it
    // expires in minutes rather than Stripe's default day.
    if (reservation === "reserved") {
      cappedSessionExpiresAt = new Date(
        Math.min(holdExpiresAt?.getTime() ?? Infinity, now.getTime() + CAPPED_SESSION_LIFETIME_MS),
      );
    }
  }
  const passThroughDiscountGuard =
    appliedPromo && guardsPassThrough
      ? await promotions.createSessionDiscount({
          stripeAccountId,
          amountOffCents: discountOffCents(discountableCents, appliedPromo.promoDiscount),
          currency,
          name: appliedPromo.code,
          idempotencyKey: idempotencyKeyFor(intent.id),
        })
      : null;
  if (passThroughDiscountGuard && passThroughDiscountGuard.status !== "created") {
    // Falling back to the percent code is no worse than refusing the booking:
    // the shop absorbs the fee's share of the discount that once. Logged.
    log("checkout.pass_through_discount_unavailable", "warn", {
      shopId: input.shopId,
      tripId: input.tripId,
      reason: passThroughDiscountGuard.status,
    });
  }
  const promotionCouponId =
    passThroughDiscountGuard?.status === "created"
      ? passThroughDiscountGuard.stripeCouponId
      : undefined;

  const offBase = promotionCouponId ? discountableCents : totalCents;
  const discountOff = takenOff(appliedPromo?.promoDiscount ?? null, offBase);

  try {
    const session = await checkout.createCheckoutSession({
      stripeAccountId,
      currency,
      lineItems: [
        ...[...tripLines.values()].map((line) => ({
          description: stripeLineDescription(
            input.describeLine({
              isDeposit: line.isDeposit,
              tripTitle: tripRow.trip.title,
              participantType: line.participantType,
            }),
          ),
          unitAmountCents: line.cents,
          quantity: line.quantity,
        })),
        // One single-quantity line per diver's priced gear, always charged in
        // full — a deposit only ever discounts the trip fee above (docs ADR
        // 20260801-checkout-upsells-rental-gear).
        ...gearLines.map((line) => ({
          description: stripeLineDescription(line.description),
          unitAmountCents: line.amountCents,
          quantity: 1,
        })),
        ...(passThroughFee
          ? [
              {
                description: stripeLineDescription(passThroughFee.name),
                unitAmountCents: passThroughFee.amountCents,
                quantity: input.bookingIds.length,
              },
            ]
          : []),
      ],
      customerEmail: input.customerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      promotionCouponId,
      expiresAt: cappedSessionExpiresAt,
      // One or the other, never both: Stripe reads a session's `discounts` as a
      // list and would happily apply two.
      promotionCode: promotionCouponId ? undefined : input.promotionCode,
      taxEnabled,
      // Deterministic per-attempt key: a retry of this same intent (a lost
      // response, a redeployed process) converges on the one session Stripe
      // already created instead of minting a second one (CR-005).
      idempotencyKey: idempotencyKeyFor(intent.id),
    });
    if (session.status !== "created") {
      await resolvePaymentOperation(db, intent.id, {
        status: "failed",
        errorMessage: session.status,
      });
      return { ok: false, reason: "checkout_unavailable" };
    }
    // Committed once Stripe confirms the session, before the local insert (CR-005).
    await recordPaymentOperationStripeObject(db, intent.id, session.stripeSessionId);

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(checkoutsOfEitherPurpose)
        .values({
          shopId: input.shopId,
          tripId: input.tripId,
          stripeAccountId,
          stripeSessionId: session.stripeSessionId,
          checkoutUrl: session.checkoutUrl,
          customerEmail: input.customerEmail,
          // Snapshotted: a later currency switch never reinterprets this (ADR 20260731-shop-currency).
          currency,
          taxEnabled,
          // Provisional until the paid session reports tax.
          taxCents: null,
          amountPerDiverCents,
          totalCents,
          passThroughCents,
          isDeposit: charge.isDeposit,
          expiresAt: session.expiresAt,
          // One deal is ever recorded: if a trip deal is what Stripe applied,
          // the shop-wide code was not spent and has no redemption to record
          // against it.
          dealId: appliedPromo?.source === "trip" ? appliedPromo.id : (input.shopPromo?.id ?? null),
          promoCode: appliedPromo?.code ?? input.shopPromo?.code ?? null,
          appliedDiscountPercent,
          appliedDiscountCents,
          discountOffCents: discountOff,
        })
        .returning();
      if (!row) throw new Error("startBookingCheckout: insert returned no row");
      await tx.insert(checkoutBookingsOfEitherPurpose).values(
        input.bookingIds.map((bookingId) => ({
          shopId: input.shopId,
          checkoutId: row.id,
          bookingId,
          tripCents: tripCentsByBooking.get(bookingId) ?? 0,
          gearCents: gearCentsByBooking.get(bookingId) ?? 0,
          passThroughCents: passThroughFee?.amountCents ?? 0,
        })),
      );
      return row;
    });
    await resolvePaymentOperation(db, intent.id, { status: "succeeded" });

    return { ok: true, checkout: created, reused: false };
  } finally {
    // The claim only kept concurrent attempts out; release it either way.
    await releaseBookingCheckoutClaim(db, input.bookingIds, intent.id);
  }
}

/** The two snapshot columns: a percent as itself, a fixed amount as what it takes off, capped at the discountable lines. */
function discountSnapshot(discount: PromoDiscount | null, discountableCents: number) {
  return {
    appliedDiscountPercent: discount?.kind === "percent" ? discount.percent : null,
    appliedDiscountCents:
      discount?.kind === "amount" ? discountOffCents(discountableCents, discount) || null : null,
  };
}

/** What the promotion takes off `base`, or null. */
function takenOff(discount: PromoDiscount | null, base: number): number | null {
  return discount ? discountOffCents(base, discount) || null : null;
}
