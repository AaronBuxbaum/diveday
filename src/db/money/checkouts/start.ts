import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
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
  bookingCheckoutBookings,
  bookingCheckouts,
  bookingPayments,
  bookings,
  courses,
  trips,
} from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { liveTrip } from "@/db/trips/trips-live";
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
  /**
   * Priced rental gear a diver chose at booking, one entry per booking that
   * has any (docs ADR 20260801-checkout-upsells-rental-gear). Each becomes its
   * own single-quantity Stripe line alongside the trip-fee line, and is always
   * charged in full — the trip's deposit policy applies only to the trip fee.
   * A bookingId outside `bookingIds`, or a non-positive amount, is dropped
   * rather than trusted.
   */
  gearLines?: Array<{ bookingId: string; description: string; amountCents: number }>;
  /**
   * A Stripe `PromotionCode` id, already resolved and scope-checked by the
   * caller — `getActiveTripPromoByCode` (src/features/money/trip-promos.ts) for a
   * trip-scoped last-minute deal, or `getRedeemableShopPromo`
   * (src/db/money/shop-promos.ts) for a shop-wide code — never a raw diver-typed
   * code. Only ever passed on a fresh checkout attempt, not a reuse (docs ADRs
   * 20260727-last-minute-fill-promos, 20260729-shop-promo-codes).
   */
  promotionCode?: string;
  /**
   * The shop-wide promo row behind `promotionCode`, when that's where it came
   * from. Snapshotted onto the checkout so a completed session can record its
   * redemption, and so a later edit to the code can't rewrite what this diver
   * was quoted. Absent for a trip-scoped last-minute code, which arrives on
   * `tripPromo` below instead.
   */
  shopPromo?: CheckoutPromo;
  /**
   * The trip-scoped last-minute deal behind `promotionCode`, when *that's*
   * where it came from (`getActiveTripPromoByCode`, src/features/money/trip-promos.ts).
   * The counterpart to `shopPromo`; the caller resolves one or the other, never
   * both.
   *
   * Snapshotted for the same reason `shopPromo` is, plus one this flavor made
   * unavoidable: a trip deal is Stripe's object end to end, so before this it
   * left no local trace on the checkout at all and a completion carrying no
   * `amount_total` could not tell a discounted session from an undiscounted
   * one — and recorded the party at pre-discount amounts, above what the one
   * shared payment intent had actually captured (PAY-M3).
   */
  tripPromo?: CheckoutPromo;
  /**
   * The words for the single line on the hosted Stripe page. Supplied by the
   * caller because this layer returns codes, not sentences (docs ADR
   * 20260731-domain-layer-copy-leaks) — but supplied as a *callback* rather
   * than a finished string, because only this function knows two things the
   * caller doesn't: whether the charge is a deposit or the whole fare
   * (`checkoutCharge` decides that here, from the trip's own deposit policy),
   * and the trip's title (looked up below). The caller answers "what would
   * you call it, given these parts?" in its own locale.
   *
   * Whatever it returns is what Stripe shows the diver on the hosted page and
   * keeps on the session and receipt forever, so it is composed once, at
   * checkout time, in the language the diver is reading right then — never
   * re-translated afterwards, which would make our record of the charge
   * disagree with theirs.
   */
  describeLine: (parts: {
    isDeposit: boolean;
    tripTitle: string;
    /**
     * Whose seat the line is for. Absent or `diver` is the trip fee as it has
     * always read; a snorkeler's or a rider's line is named as such so the
     * hosted page and the receipt say what was bought (ADR
     * 20261007-participant-types).
     */
    participantType?: ParticipantType;
  }) => string;
};

/**
 * One promotion as the booking path resolved it: a percent, or a fixed amount
 * in minor units (`discountAmountCents`), exactly one of the two — the row's
 * own columns, handed on as they were read.
 */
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
 * Hand a fresh public booking (or party) a hosted Stripe Checkout on the
 * shop's connected account. Deliberately additive to the capacity-safe
 * booking transaction: the seats are already committed before this runs, so a
 * Stripe failure can only ever degrade to today's book-now-pay-later flow,
 * never to a lost seat or a phantom charge (docs ADR
 * 20260721-checkout-at-booking).
 *
 * Fails closed on anything ambiguous: no connected charges-enabled account,
 * an unpriced trip, or a booking that isn't an active row of this shop+trip.
 * An open, unexpired checkout already covering one of these bookings is
 * reused rather than minting a second Stripe session for the same seats.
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
    .select({ trip: trips, course: courses })
    .from(trips)
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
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
  // The figure stored as `amount_per_diver_cents` and compared for staleness
  // stays the trip's own diver charge, exactly as before; a party with no
  // priced diver seat stores its first priced seat's charge instead. Every
  // seat's own figure is on its `booking_checkout_bookings` row either way.
  const charge =
    checkoutCharge(tripRow.trip, tripRow.course) ??
    [...seatCharges.values()].find((c) => c !== null) ??
    NO_CHARGE;
  const amountPerDiverCents = charge.amountCents;
  // The shop's own currency, never the connected account's and never a
  // hardcoded "usd" (docs ADR 20260731-shop-currency). `amountPerDiverCents`
  // is already an integer count of this currency's minor unit, so it reaches
  // Stripe unchanged — there is no divisor anywhere on this path.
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

  // Nothing here may charge a seat the shop has already taken money for. Until
  // now the only thing standing between a diver and a second full charge was
  // `canPay` on the /ready page — a UI boolean, on a page reached by a
  // capability URL that is shared by design. `partly_refunded` is the state
  // that made that gap reachable (it settles, but was absent from `canPay`
  // until issue #699's security review), and `paid` was one forgotten
  // condition away from the same thing. This is the boundary that actually
  // charges money, so it asks for itself.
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

  // The promotion this attempt is actually *applying* — snapshotted onto the
  // row below so the discount stays reconstructible later without a network
  // call (PAY-M3). Gated on `promotionCode`, the thing Stripe is genuinely
  // told about: a promo the caller merely resolved but never handed over
  // discounts nothing, and recording it would understate what this session
  // captured. Trip deal first, mirroring the caller's own resolution order;
  // the two are mutually exclusive (a check constraint on the table holds it).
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
  // Everything but the third-party fee, which no promotion may touch (#1019).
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
    // A pending row with no hosted page is not reusable, and the erasure path
    // depends on that: `anonymizeDiver` nulls `checkout_url` on every checkout
    // minted with an erased diver's address, including a party they paid for
    // and hold no seat on (src/features/records/anonymize.ts, issue #1722). Dropping this
    // clause would hand the next caller on those same bookings the page minted
    // for the diver we just told the shop had been erased.
    hasPageFor(existing, input.customerEmail) &&
    (!existing.expiresAt || existing.expiresAt > nowDate()) &&
    (await checkoutCoversExactly(db, input.shopId, existing.id, input.bookingIds))
  ) {
    // …and only if the diver would still be charged what it was minted for
    // (PAY-L2). Stripe holds a session's amounts for its whole life, so a
    // reprice, a new deposit policy, a currency switch, changed gear or a code
    // the diver has only just entered all leave this row quoting a figure the
    // shop is no longer asking for.
    if (
      stillQuotesCurrentCharge(existing, {
        amountPerDiverCents,
        totalCents,
        isDeposit: charge.isDeposit,
        currency,
        taxEnabled,
        passThroughCents,
        appliedDiscountPercent,
        appliedDiscountCents,
        promoResolved: input.promotionCode !== undefined,
      })
    ) {
      return { ok: true, checkout: existing, reused: true };
    }
    // Retire it before minting the replacement, and unconditionally — a Stripe
    // failure below must not leave the stale figure payable as a consolation
    // prize; it is retired precisely *because* its figure is wrong, and an
    // outage does not make it right. Local only, like every other retirement on
    // this path (`rescheduleBooking`, src/db/bookings/bookings/): the hosted session
    // stays genuinely completable at Stripe until its own longer expiry, and
    // what actually closes that loophole is `markCheckoutPaidBySessionId`
    // refusing to settle a checkout whose local status is no longer `pending`.
    await retireStaleCheckout(db, existing);
  }

  if (holdExpiresAt === null) return { ok: false, reason: "hold_checkout_window" };

  // Durable evidence this attempt exists, written and committed before
  // Stripe is ever called (CR-005) — a crash mid-attempt still leaves this
  // row for reconciliation (the `payment_operation` kind of `src/db/platform/unfinished.ts`) instead of no trace
  // at all.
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

  // A promotion must never discount the pass-through fee: that money is
  // remitted to a third party in full (issue #1019). Stripe cannot exempt an
  // inline `price_data` line, so the percent is worked out here against the
  // discountable lines and handed over as a fixed amount.
  //
  // Only in this combination. With no fee, or no promotion, the shop's own
  // percent promotion code goes to Stripe exactly as before.
  const guardsPassThrough = passThroughCents > 0 && discountableCents > 0;
  // The local ledger is the authority on a capped discount's uses, on every
  // path. The one-off coupon below counts against no cap at Stripe, so uses
  // spent through it are invisible to Stripe's `max_redemptions`; if only the
  // fee path asked the ledger, a code exhausted there would get its whole cap
  // again from Stripe the day the fee came off (and through the coupon-failure
  // fallback, which hands Stripe the real code). So every attempt that applies
  // a discount reserves one use under the code's own lock before Stripe is
  // called, and an exhausted code is refused with a reason the diver can act
  // on (layer-7 security review).
  let cappedSessionExpiresAt: Date | undefined = holdExpiresAt;
  // Retire other pending pages over these seats, promo or not: two live ones would double-pay (#2474).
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
    // Durable the moment Stripe confirms the session exists — its own
    // committed write, before the local insert below that could still fail.
    // A crash between here and that insert leaves the intent `started` but
    // with a Stripe session id an operator can find and reconcile, instead
    // of nothing at all (CR-005).
    await recordPaymentOperationStripeObject(db, intent.id, session.stripeSessionId);

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(bookingCheckouts)
        .values({
          shopId: input.shopId,
          tripId: input.tripId,
          stripeAccountId,
          stripeSessionId: session.stripeSessionId,
          checkoutUrl: session.checkoutUrl,
          customerEmail: input.customerEmail,
          // Snapshotted, not a foreign key to today's shop setting: this row
          // is evidence of what the diver was asked for. A shop that later
          // switches currency must never reinterpret a settled amount
          // (docs ADR 20260731-shop-currency).
          currency,
          taxEnabled,
          // The tax on a newly-created Checkout can be provisional: Stripe may
          // not know the customer's location until the hosted page is
          // completed. Only a paid-session response is tax evidence, so do not
          // let an initial zero prevent the completion webhook from recording
          // the final amount.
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
      await tx.insert(bookingCheckoutBookings).values(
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
    // The claim's only job was to keep a concurrent attempt out while this
    // one was in flight; once resolved (either way), the checkout's own
    // `pending` status (on success) or the freed claim (on failure) is what
    // future callers check.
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

/**
 * What the promotion really takes off, or null for none, out of `base`: the
 * discountable lines when the fixed coupon guards the park fee, the gross when
 * Stripe gets the percent code itself.
 */
function takenOff(discount: PromoDiscount | null, base: number): number | null {
  return discount ? discountOffCents(base, discount) || null : null;
}
