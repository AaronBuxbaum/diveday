import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { nowDate } from "@/lib/clock";
import { checkoutCharge, seatCheckoutCharge } from "@/lib/deposits";
import { groupHoldCheckoutDeadline } from "@/lib/group-holds";
import { log } from "@/lib/log";
import { isDiver, type ParticipantType } from "@/lib/participant-types";
import { parsePassThroughFee, passThroughTotalCents } from "@/lib/pass-through-fee";
import { capturedPaymentStatuses } from "@/lib/payment-source";
import {
  type CheckoutProvider,
  sessionIsSettled,
  stripeLineDescription,
} from "@/lib/payments/checkout";
import type { PromotionProvider } from "@/lib/payments/promotions";
import { allocateSettledTotal } from "@/lib/payments/settlement";
import { discountOffCents, type PromoDiscount, promoDiscountOf } from "@/lib/promo-codes";
import { fareCheckout, tipCheckout } from "./checkout-purpose";
import type { AppDb, AppTransaction, DbExecutor } from "./client";
import { recordCheckoutCollection } from "./collection-ledger";
import { countConsumedEntitlementsForBookings } from "./dive-packages";
import {
  checkoutPaidKey,
  enqueueCheckoutIntegrationEvent,
  enqueueTipIntegrationEvent,
} from "./integration-events";
import { boundLockWaits } from "./lock-bounds";
import {
  claimBookingsForCheckout,
  idempotencyKeyFor,
  recordPaymentOperationStripeObject,
  releaseBookingCheckoutClaim,
  resolvePaymentOperation,
  startPaymentOperation,
} from "./payment-operations";
import { setBookingPaymentIfNotFinal } from "./payments";
import { reserveDiscountUse } from "./promo-caps";
import type { BookingCheckout } from "./schema";
import {
  bookingCheckoutBookings,
  bookingCheckouts,
  bookingPayments,
  bookings,
  courses,
  trips,
} from "./schema";
import { getShopById } from "./shops";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTaxEnabled,
} from "./stripe-accounts";
import {
  checkoutProviderFromEnvironment,
  promotionProviderFromEnvironment,
} from "./stripe-providers";
import { liveTrip } from "./trips-live";
import { seatHeld } from "./trips-queries";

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
   * (src/db/shop-promos.ts) for a shop-wide code — never a raw diver-typed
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
    // this path (`rescheduleBooking`, src/db/bookings.ts): the hosted session
    // stays genuinely completable at Stripe until its own longer expiry, and
    // what actually closes that loophole is `markCheckoutPaidBySessionId`
    // refusing to settle a checkout whose local status is no longer `pending`.
    await retireStaleCheckout(db, existing);
  }

  if (holdExpiresAt === null) return { ok: false, reason: "hold_checkout_window" };

  // Durable evidence this attempt exists, written and committed before
  // Stripe is ever called (CR-005) — a crash mid-attempt still leaves this
  // row for reconciliation (the `payment_operation` kind of `src/db/unfinished.ts`) instead of no trace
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

/** What a fresh attempt right now would charge, for comparison against a stored session. */
type CurrentCharge = {
  amountPerDiverCents: number;
  totalCents: number;
  isDeposit: boolean;
  currency: string;
  taxEnabled: boolean;
  passThroughCents: number;
  /** The percent this attempt would hand Stripe, or null for no percent discount. */
  appliedDiscountPercent: number | null;
  /** The fixed minor units this attempt would take off, or null for none. */
  appliedDiscountCents: number | null;
  /**
   * Whether this caller resolved a promotion at all — *not* whether one
   * applied. See the one-directional rule in {@link stillQuotesCurrentCharge}.
   */
  promoResolved: boolean;
};

/**
 * Whether a stored pending session still quotes what the diver would be charged
 * now (PAY-L2).
 *
 * A `booking_checkouts` row is evidence of what the diver was asked for at the
 * moment it was minted, and Stripe holds those amounts for the whole life of
 * the hosted session — completing it a week later charges the old figure, not
 * today's. So every input that moves the figure is compared:
 *
 * - `amountPerDiverCents` and `isDeposit` — one `checkoutCharge` answer, two
 *   columns. They move separately: a trip repriced from $180 to $210 changes the
 *   first, and a deposit policy arriving on a $180 trip changes both *and* the
 *   meaning of the charge (part now, balance later), which the hosted page says
 *   out loud.
 * - `totalCents` — party size and this diver's priced gear, which the trip fee
 *   alone cannot see.
 * - `currency` — 18000 of one currency's minor unit is not 18000 of another's
 *   (docs ADR 20260731-shop-currency).
 *
 * **The promotion comparison is deliberately one-directional.** A caller that
 * resolved a code (`promotionCode` present) is compared strictly: a session
 * minted at a different percent, or at none, no longer matches. A caller that
 * resolved *nothing* is not evidence the discount went away — `payForBooking`
 * and the ready page's Pay button (`src/app/s/[shopSlug]/trips/[id]/actions.ts`,
 * `src/app/(token)/ready/[token]/booking-actions.ts`) never resolve a code at all, because a
 * diver returning to a session they already hold has typed nothing new. Treating
 * that silence as "the promo is gone" would retire every discounted session on
 * the diver's way back to it and re-mint at full price, which is this ticket's
 * own harm pointed the other way. Whether a code is still *live* is Stripe's
 * question, not ours: the discount is attached to the session it already
 * created, and this layer never re-litigates it.
 */
function stillQuotesCurrentCharge(existing: BookingCheckout, current: CurrentCharge): boolean {
  if (!quotesCurrentTripCharge(existing, current)) return false;
  if (existing.passThroughCents !== current.passThroughCents) return false;
  if (existing.totalCents !== current.totalCents) return false;
  if (!current.promoResolved) return true;
  return (
    existing.appliedDiscountPercent === current.appliedDiscountPercent &&
    existing.appliedDiscountCents === current.appliedDiscountCents
  );
}

/**
 * The part of {@link stillQuotesCurrentCharge} that depends on nothing but the
 * trip and the shop — so it can also be answered for a lone stored row, with no
 * caller-supplied party, gear, or code to compare against (see
 * {@link retirePendingCheckoutIfRepriced}).
 */
function quotesCurrentTripCharge(
  existing: BookingCheckout,
  current: Pick<
    CurrentCharge,
    "amountPerDiverCents" | "isDeposit" | "currency" | "taxEnabled" | "passThroughCents"
  >,
): boolean {
  return (
    existing.amountPerDiverCents === current.amountPerDiverCents &&
    existing.isDeposit === current.isDeposit &&
    existing.currency === current.currency &&
    existing.taxEnabled === current.taxEnabled &&
    existing.passThroughCents === current.passThroughCents
  );
}

/**
 * The same staleness rule (PAY-L2) applied to the *other* way a pending session
 * is handed back: the confirmation panel's "Finish paying", which links
 * `booking_checkouts.checkout_url` straight to Stripe rather than going through
 * `startBookingCheckout` (`src/app/s/[shopSlug]/trips/[id]/page.tsx`). Fixing
 * only the reuse branch above would leave the most-travelled path still handing
 * over the old figure.
 *
 * Compares only what a lone row can be compared on — the trip's own charge and
 * the shop's currency. The party is whatever this row already covers, the gear
 * is this diver's own recorded selection, and the panel resolves no promotion
 * code, so none of those three is a change anyone made.
 *
 * Returns the row to keep using, or the retired one. Retired is not a dead end
 * for the diver: with no live pending checkout the panel falls through to its
 * "Pay now" form, which mints a fresh session at today's price through
 * `startBookingCheckout` — so the figure they see on Stripe's hosted page is
 * the one the shop is actually asking for.
 */
export async function retirePendingCheckoutIfRepriced(
  db: AppDb,
  shopId: string,
  existing: BookingCheckout,
): Promise<BookingCheckout> {
  if (existing.status !== "pending") return existing;

  const [tripRow] = await db
    .select({ trip: trips, course: courses })
    .from(trips)
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(trips.id, existing.tripId), eq(trips.shopId, shopId), liveTrip()))
    .limit(1);
  // No trip, or a trip that no longer prices at all: nothing to compare
  // against, and inventing a mismatch out of missing data would retire a
  // perfectly good session. Leave it exactly as it is.
  if (!tripRow) return existing;
  // A snorkeler's or a rider's seat is quoted on its own row at its own price
  // and never discounted by a prepaid dive, so its stored `trip_cents` is
  // exactly what that seat would be charged now. A seat repriced since (or no
  // longer priced at all) is a stale quote, the same as a diver's fare moving.
  const nonDiverSeats = (
    await db
      .select({
        participantType: bookings.participantType,
        tripCents: bookingCheckoutBookings.tripCents,
      })
      .from(bookingCheckoutBookings)
      // diveday:any-checkout-purpose: the links of a checkout already read as a fare
      .innerJoin(bookings, eq(bookings.id, bookingCheckoutBookings.bookingId))
      .where(
        and(
          eq(bookingCheckoutBookings.checkoutId, existing.id),
          eq(bookingCheckoutBookings.shopId, shopId),
          eq(bookings.shopId, shopId),
        ),
      )
  ).filter((seat) => !isDiver(seat.participantType));
  const nonDiverRepriced = nonDiverSeats.some(
    (seat) =>
      seat.tripCents !== null &&
      seat.tripCents !==
        (seatCheckoutCharge(tripRow.trip, tripRow.course, seat.participantType)?.amountCents ?? 0),
  );
  if (nonDiverRepriced) {
    await retireStaleCheckout(db, existing);
    return { ...existing, status: "expired" };
  }
  const charge = checkoutCharge(tripRow.trip, tripRow.course);
  if (charge === null) return existing;

  const currency = await getShopCurrency(db, shopId);
  const taxEnabled = await getShopTaxEnabled(db, shopId);
  const [{ diverCount }] = await db
    .select({ diverCount: sql<number>`count(*)` })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    .where(eq(bookingCheckoutBookings.checkoutId, existing.id));
  if (
    quotesCurrentTripCharge(existing, {
      amountPerDiverCents: charge.amountCents,
      isDeposit: charge.isDeposit,
      currency,
      taxEnabled,
      passThroughCents: passThroughTotalCents(
        parsePassThroughFee((await getShopById(db, shopId))?.passThroughFee),
        Number(diverCount ?? 0),
      ),
    })
  ) {
    return existing;
  }
  await retireStaleCheckout(db, existing);
  return { ...existing, status: "expired" };
}

/**
 * How long a session spending a capped discount's one-off coupon stays
 * payable. Stripe's floor is 30 minutes out; one more keeps the request clear
 * of it whatever the round trip takes.
 */
const CAPPED_SESSION_LIFETIME_MS = 31 * 60 * 1000;

/** Retire every pending checkout covering any of these bookings, whatever else it covers. */
async function retireOverlappingPendingCheckouts(
  db: AppDb,
  shopId: string,
  bookingIds: string[],
): Promise<void> {
  const overlapping = await db
    .selectDistinct({ checkout: bookingCheckouts })
    .from(bookingCheckouts)
    .innerJoin(
      bookingCheckoutBookings,
      and(
        eq(bookingCheckoutBookings.checkoutId, bookingCheckouts.id),
        eq(bookingCheckoutBookings.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.status, "pending"),
        // A seat's new quote never withdraws a diver's open tip.
        fareCheckout(),
        inArray(bookingCheckoutBookings.bookingId, bookingIds),
      ),
    );
  for (const { checkout } of overlapping) await retireStaleCheckout(db, checkout);
}

/**
 * Retire a pending session whose figure no longer matches, so nothing can hand
 * it back and no later completion can attribute its stale price to these seats.
 *
 * `pending → expired` is the existing terminal for "this local checkout is no
 * longer payable" — the same one `rescheduleBooking` and
 * `markCheckoutPaymentFailedBySessionId` write. Scoped to `pending` so a
 * completion that landed between the read above and this write is never
 * demoted: money that already moved outranks a stale quote.
 *
 * Deliberately touches no `booking_payments` row and no booking. The seats were
 * committed before checkout ever ran (docs ADR 20260721-checkout-at-booking) and
 * this is a quote being withdrawn, not a payment being reversed.
 */
async function retireStaleCheckout(db: AppDb, existing: BookingCheckout): Promise<void> {
  await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: retires a pending fare already read by its id
    .set({ status: "expired" })
    .where(and(eq(bookingCheckouts.id, existing.id), eq(bookingCheckouts.status, "pending")));
  log("checkout.retired_stale_quote", "info", {
    shopId: existing.shopId,
    checkoutId: existing.id,
    stripeSessionId: existing.stripeSessionId,
    quotedTotalCents: existing.totalCents,
  });
}

/**
 * Whether the pending row still has a hosted page, minted for this address.
 * No page (erased, above) is not reusable; and a seat's claimer is a different
 * person from the lead who paid for it before the claim, so they are never
 * handed the lead's page, receipt and Stripe customer (issue #2474).
 */
function hasPageFor(checkout: BookingCheckout, customerEmail: string): boolean {
  return (
    Boolean(checkout.checkoutUrl) &&
    checkout.customerEmail?.toLowerCase() === customerEmail.toLowerCase()
  );
}

/**
 * A pending session is only safe to hand out again if it covers exactly the
 * requested party. A changed composition (someone cancelled, someone joined)
 * means a different quantity and total — and completing the old session would
 * mark the *old* linked bookings paid, not the party the diver is looking at.
 */
async function checkoutCoversExactly(
  db: DbExecutor,
  shopId: string,
  checkoutId: string,
  bookingIds: string[],
): Promise<boolean> {
  const linked = await db
    .select({ bookingId: bookingCheckoutBookings.bookingId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    // Shop-scoped like every other read in this file. The checkout was resolved
    // under the shop scope and its links are same-shop by construction, so no
    // result moves — the predicate is here so the rule holds by inspection.
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.checkoutId, checkoutId),
      ),
    );
  if (linked.length !== bookingIds.length) return false;
  const requested = new Set(bookingIds);
  return linked.every((row) => requested.has(row.bookingId));
}

/** The most recent checkout linked to any of these bookings. */
async function latestCheckoutForBookingIds(
  db: DbExecutor,
  shopId: string,
  bookingIds: string[],
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select({ checkout: bookingCheckouts })
    .from(bookingCheckoutBookings)
    .innerJoin(bookingCheckouts, eq(bookingCheckouts.id, bookingCheckoutBookings.checkoutId))
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        inArray(bookingCheckoutBookings.bookingId, bookingIds),
        // A seat's payment panel, party receipt and reuse check read its fare;
        // a later tip on the same booking is not its checkout (issue #2718).
        fareCheckout(),
      ),
    )
    .orderBy(desc(bookingCheckouts.createdAt))
    .limit(1);
  return row?.checkout ?? null;
}

/**
 * **What the party paid by card**, for the lead's confirmation (#2447): the
 * completed checkout this booking leads, the total Stripe itself reported as
 * settled (`settled_total_cents`, discount and tax already in it), and how
 * many seats it covered. Display only.
 *
 * Null unless every part is Stripe's own: no completed checkout, no settled
 * figure (never the asked total in its place, which a discount or tax makes
 * wrong), or a booking that is a party member's own seat rather than the one
 * that paid. Null too once anything was refunded or a seat it covered was
 * cancelled: the figure would no longer be what the party paid for.
 */
export async function settledPartyPayment(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<{ checkoutId: string; amountCents: number; currency: string; seats: number } | null> {
  const [booking] = await db
    .select({ partyLeadBookingId: bookings.partyLeadBookingId })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!booking || booking.partyLeadBookingId) return null;
  const checkout = await latestCheckoutForBookingIds(db, shopId, [bookingId]);
  if (checkout?.status !== "completed" || !checkout.settledTotalCents) return null;
  // Only while it is still the whole truth: a refund or a cancelled seat
  // since means the settled total no longer says what the party paid for.
  if (checkout.refundedCents > 0) return null;
  const covered = await db
    .select({ bookingId: bookingCheckoutBookings.bookingId, status: bookings.status })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingCheckoutBookings.bookingId), eq(bookings.shopId, shopId)),
    )
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.checkoutId, checkout.id),
      ),
    );
  if (covered.some((seat) => seat.status === "cancelled")) return null;
  return {
    checkoutId: checkout.id,
    amountCents: checkout.settledTotalCents,
    currency: checkout.currency,
    seats: Math.max(1, covered.length),
  };
}

/** The most recent checkout for one booking — drives the confirmation page's payment panel. */
export async function getLatestCheckoutForBooking(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<BookingCheckout | null> {
  return latestCheckoutForBookingIds(db, shopId, [bookingId]);
}

/**
 * The most this checkout can have captured, for the branch where Stripe
 * reported no `amount_total` of its own (PAY-M3).
 *
 * `totalCents` is what DiveDay asked for and equals the sum of the per-booking
 * asks, so prorating against it just hands every booking its own ask back —
 * fine for an undiscounted session, wrong for a discounted one, where those
 * shares sum above what the single shared payment intent actually captured and
 * the first party member to cancel can drain more than their share of it.
 *
 * `discount_off_cents` is the whole answer: what the promotion took off *this*
 * session, recorded when the session was created from whichever promotion the
 * caller applied and however Stripe was told (a fixed coupon sparing the
 * pass-through fee, or the percent code over the gross). Never re-derived from
 * whatever deal happens to be live on the trip: that would discount full-price
 * divers on a promoted trip and under-refund people who owe nothing.
 *
 * Reads only rows, never Stripe: this runs inside the completion transaction.
 */
function attributableTotalCents(checkout: BookingCheckout): number {
  return checkout.totalCents - (checkout.discountOffCents ?? 0);
}

/**
 * Record the `cus_…` Stripe created for this session, once Stripe says one
 * exists.
 *
 * Nothing local knew a Customer id for a booking checkout before this, so diver
 * erasure could raise no obligation against one — a promise silently unkept
 * rather than a bug (issue #1621). Sessions are opened with
 * `customer_creation: "if_required"`, so **a null column means Stripe created
 * no Customer**, and the erasure raising nothing for it is the honest answer
 * rather than a miss.
 *
 * Write-once: the update also requires `stripe_customer_id IS NULL`, so a
 * replayed webhook or a second refresh is a no-op and Stripe's first word
 * stands. Returns whether a row moved, which is what lets the webhook fall
 * through to the tip table on the shared session-id space.
 */
export async function recordCheckoutStripeCustomer(
  db: DbExecutor,
  input: {
    stripeSessionId: string;
    stripeCustomerId: string;
    /** See markCheckoutPaidBySessionId — the same defense-in-depth cross-check. */
    expectedAccountId?: string;
  },
): Promise<boolean> {
  if (input.stripeCustomerId.trim().length === 0) return false;
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a Stripe session-id write, the same fact on a fare or a tip
    .set({ stripeCustomerId: input.stripeCustomerId })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, input.stripeSessionId),
        isNull(bookingCheckouts.stripeCustomerId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: bookingCheckouts.id });
  return updated !== undefined;
}

/**
 * Remember which PaymentIntent this session settled through — the one handle a
 * later `charge.refunded` or `charge.dispute.*` event carries back to the
 * checkout (ADR 20261009-stripe-reversals-reach-diveday). Write-once like the
 * Customer id above, with the same account cross-check.
 */
export async function recordCheckoutPaymentIntent(
  db: DbExecutor,
  input: { stripeSessionId: string; paymentIntentId: string; expectedAccountId?: string },
): Promise<boolean> {
  if (input.paymentIntentId.trim().length === 0) return false;
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a Stripe session-id write, the same fact on a fare or a tip
    .set({ stripePaymentIntentId: input.paymentIntentId })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, input.stripeSessionId),
        isNull(bookingCheckouts.stripePaymentIntentId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: bookingCheckouts.id });
  return updated !== undefined;
}

/**
 * **Withdraw every pending checkout quoting this seat**, for a writer that has
 * just released it (the desk's "Turned away" and "Not here"; layer 3 re-review,
 * dde-3 #3). The caller holds the seat's lock, the order every checkout-retiring
 * writer takes (issue #2335). A tab completed afterwards lands as paid after
 * close (`markCheckoutPaidBySessionId`), money for a person to refund, never a
 * payment booked to a seat the shop may have sold.
 */
export async function expirePendingCheckoutsForBooking(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<void> {
  const linked = tx
    .select({ id: bookingCheckoutBookings.checkoutId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the update below names the fare
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.bookingId, bookingId),
      ),
    );
  await tx
    .update(bookingCheckouts)
    .set({ status: "expired" })
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.status, "pending"),
        // The seat's quote, not a tip the diver opened on its recap.
        fareCheckout(),
        inArray(bookingCheckouts.id, linked),
      ),
    );
}

/**
 * Lock every seat a checkout covers, in id order, before anything touches the
 * checkout row itself. The one lock order for a seat and its checkout (issue
 * #2335): the expiring writers in `src/db/bookings.ts` hold the seat and then
 * retire its checkout, so every writer that also reaches the seat takes the
 * seats first too. Id order keeps two such writers over the same party from
 * deadlocking on each other.
 *
 * The link rows are written once, when the session is opened, and never moved,
 * so reading them before the checkout's own lock names the same seats the
 * cascade below writes.
 */
async function lockCheckoutSeatsBySessionId(
  tx: AppTransaction,
  stripeSessionId: string,
): Promise<void> {
  const seats = await tx
    .select({ bookingId: bookingCheckoutBookings.bookingId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: locks whichever seat the session covers; a tip's one seat is harmless to lock
    .innerJoin(
      bookingCheckouts,
      and(
        eq(bookingCheckouts.id, bookingCheckoutBookings.checkoutId),
        eq(bookingCheckouts.shopId, bookingCheckoutBookings.shopId),
      ),
    )
    .where(eq(bookingCheckouts.stripeSessionId, stripeSessionId));
  await lockSeatsInOrder(
    tx,
    seats.map((seat) => seat.bookingId),
  );
}

/** `SELECT … FOR UPDATE` over these bookings, in id order. */
export async function lockSeatsInOrder(tx: AppTransaction, bookingIds: string[]): Promise<void> {
  if (bookingIds.length === 0) return;
  await boundLockWaits(tx);
  await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(inArray(bookings.id, bookingIds))
    .orderBy(asc(bookings.id))
    .for("update");
}

function logPaidDisqualified(
  checkout: Pick<BookingCheckout, "shopId" | "id" | "stripeSessionId">,
  localStatus: string,
): void {
  log("checkout.paid_disqualified", "error", {
    shopId: checkout.shopId,
    checkoutId: checkout.id,
    stripeSessionId: checkout.stripeSessionId,
    localStatus,
  });
}

/**
 * Mark a checkout paid from Stripe's own evidence and cascade every covered
 * booking through the shared payment gate, both in one transaction so a
 * crash between the two writes can never leave the checkout "completed"
 * with a booking still unpaid. Idempotent and self-healing: an
 * already-completed checkout still re-runs the booking cascade (rather than
 * short-circuiting), so a replay repairs a booking-payment write that failed
 * after an earlier run's status update committed, instead of silently
 * no-op'ing forever. A booking already refunded or waived is never regressed
 * back to paid by a duplicate or out-of-order webhook (CR-004).
 */
export async function markCheckoutPaidBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
  /**
   * Stripe's own `amount_total` for the completed session — what actually
   * settled, after any discount Stripe applied. Recorded on the checkout and
   * split across the covered bookings below. Undefined/null means Stripe
   * reported no total (or the caller has none to offer, e.g. an internal
   * repair run): the covered bookings fall back to the amounts they were
   * asked for rather than being recorded as paying nothing.
   */
  settledTotalCents?: number | null,
  /** Stripe's reported tax total for the completed session. */
  settledTaxCents?: number | null,
  /**
   * Out-parameter: set `firstCompletion` true when THIS call is the one that
   * moved the checkout `pending -> completed`, and left false for a replay,
   * a repair run or a refusal. It is what lets the caller do something once
   * per payment (the party receipt, #2566) without a second durable flag: the
   * transition happens once, under the checkout's row lock. And
   * `reportedOverCeiling`: Stripe's total was more than DiveDay could have
   * asked for (the recorded figure is clamped to the ceiling), so it is not a
   * figure to read back to anyone: the receipt sends nothing.
   */
  outcome?: { firstCompletion: boolean; reportedOverCeiling?: boolean },
): Promise<BookingCheckout | null> {
  let firstCompletion = false;
  let reportedOverCeiling = false;
  const result = await db.transaction(async (tx) => {
    firstCompletion = false;
    reportedOverCeiling = false;
    // The seats first, then the checkout (issue #2335): the order every
    // writer that retires a pending checkout already takes (it holds the seat
    // it is changing, then expires the checkout quoting it). Taking the
    // checkout first and reaching each seat through the payment gate below was
    // the opposite order, and two transactions holding one row each is a
    // deadlock Postgres resolves by killing one of them.
    await lockCheckoutSeatsBySessionId(tx, stripeSessionId);
    // Locked (issue #2219): every writer that expires a pending checkout does
    // so in its own transaction (`setBookingParticipantType`, a reschedule, a
    // cancellation). Reading the status under the row's lock serializes this
    // decision against them, so an expiry that commits first is the status
    // checked below rather than one this completion silently overwrites.
    const [checkout] = await tx
      .select()
      .from(bookingCheckouts)
      // diveday:any-checkout-purpose: the one session lookup, which branches on purpose just below
      .where(eq(bookingCheckouts.stripeSessionId, stripeSessionId))
      .limit(1)
      .for("update");
    if (!checkout) return null;
    // Defense-in-depth (security review finding): a Stripe session id is
    // already globally unique across every connected account, so this
    // should never actually disagree, but cross-check the webhook event's
    // own account against the row it matched rather than trusting the id
    // match alone. `expectedAccountId === undefined` opts out (tests, an
    // internal caller with no event to cross-check).
    if (expectedAccountId !== undefined && expectedAccountId !== checkout.stripeAccountId) {
      log("checkout.paid_account_mismatch", "error", {
        checkoutId: checkout.id,
        shopId: checkout.shopId,
        expectedAccountId,
        checkoutAccountId: checkout.stripeAccountId,
      });
      return null;
    }

    // A tip settles nothing but itself (ADR 20260726-post-trip-tipping, issue
    // #2718): no seat, no payment gate, no party receipt. Checked on the locked
    // row, before any line below that reads the covered bookings.
    if (checkout.purpose === "tip") {
      return settleTipCheckout(tx, checkout, settledTotalCents);
    }

    // Anything besides `pending`/`completed` (most commonly `expired`) means
    // this checkout was already terminally disqualified locally — a departed
    // or cancelled trip, a booking that settled elsewhere, or (Codex finding)
    // a destination seat reactivated after this exact session was retired on
    // reschedule (`rescheduleBooking`, src/db/bookings.ts). Our local
    // `expired` write and Stripe's own session lifecycle are two separate
    // clocks: Stripe's hosted session can still genuinely be completed by an
    // old tab well after we've locally moved on, so a completion event
    // arriving for a disqualified checkout must never resurrect it into
    // `completed` and attribute a stale, no-longer-applicable price to
    // whatever the booking is now. `refreshCheckoutFromStripe` already
    // enforces this same "pending or completed only" invariant before ever
    // asking Stripe; this brings the webhook path in line with it. Note this
    // does NOT early-return on `completed` — a replay after a prior partial
    // run (checkout marked completed, but the payment write below never
    // landed) still needs to fall through and repair it below.
    if (checkout.status !== "pending" && checkout.status !== "completed") {
      // Never resurrected, but never dropped either (issue #2335): the
      // diver's card was charged, so the money goes on the Orders index for
      // staff to refund (`listPaidAfterCloseCheckouts`). Write-once: a
      // redelivery keeps the first report.
      if (checkout.paidAfterCloseAt === null || checkout.collectionNeedsReview) {
        const exactTotal =
          checkout.settledTotalCents ??
          (settledTotalCents !== undefined &&
          settledTotalCents !== null &&
          Number.isSafeInteger(settledTotalCents) &&
          settledTotalCents >= 0
            ? settledTotalCents
            : null);
        const exactTax =
          checkout.taxCents ??
          (settledTaxCents !== undefined &&
          settledTaxCents !== null &&
          Number.isSafeInteger(settledTaxCents) &&
          settledTaxCents >= 0 &&
          exactTotal !== null &&
          settledTaxCents <= exactTotal
            ? settledTaxCents
            : null);
        await tx
          .update(bookingCheckouts)
          .set({
            paidAfterCloseAt: checkout.paidAfterCloseAt ?? nowDate(),
            collectionNeedsReview:
              exactTotal === null || (checkout.taxEnabled && exactTax === null),
            settledTotalCents: exactTotal,
            taxCents: exactTax,
            paidAfterCloseCents: exactTotal ?? checkout.paidAfterCloseCents ?? checkout.totalCents,
          })
          .where(and(eq(bookingCheckouts.id, checkout.id), fareCheckout()));
      }
      await recordCheckoutCollection(tx, checkout.shopId, checkout.id);
      logPaidDisqualified(checkout, checkout.status);
      return null;
    }

    // Stripe's reported totals, kept only when they are usable figures. An
    // already-recorded total or tax amount is never overwritten — the first
    // completion's evidence stands; a later delivery may only fill in null.
    const reportedSettledCents =
      settledTotalCents !== undefined &&
      settledTotalCents !== null &&
      Number.isInteger(settledTotalCents) &&
      settledTotalCents >= 0
        ? settledTotalCents
        : null;
    const reportedTaxCents =
      checkout.taxEnabled &&
      settledTaxCents !== undefined &&
      settledTaxCents !== null &&
      Number.isInteger(settledTaxCents) &&
      settledTaxCents >= 0
        ? settledTaxCents
        : null;
    // Tax is added on top of the quoted, pre-tax total. Keep the same
    // proportional-allocation precondition as before, but widen it by the
    // Stripe-reported tax rather than treating a legitimate tax-inclusive
    // total as an overcharge. If tax evidence is absent, the conservative
    // pre-tax ceiling remains in force.
    const taxCeiling = checkout.taxEnabled ? (reportedTaxCents ?? checkout.taxCents ?? 0) : 0;
    const settledCeiling = checkout.totalCents + taxCeiling;
    if (reportedTaxCents !== null && reportedTaxCents > (reportedSettledCents ?? settledCeiling)) {
      log("checkout.tax_over_total", "error", {
        shopId: checkout.shopId,
        checkoutId: checkout.id,
        stripeSessionId: checkout.stripeSessionId,
        reportedTaxCents,
        reportedSettledCents,
      });
    }
    const usableTaxCents =
      reportedTaxCents === null
        ? null
        : Math.min(reportedTaxCents, reportedSettledCents ?? checkout.totalCents);
    if (reportedSettledCents !== null && reportedSettledCents > settledCeiling) {
      reportedOverCeiling = true;
      log("checkout.settled_total_over_asked", "error", {
        shopId: checkout.shopId,
        checkoutId: checkout.id,
        stripeSessionId: checkout.stripeSessionId,
        reportedCents: reportedSettledCents,
        askedCents: checkout.totalCents,
        taxCents: taxCeiling,
      });
    }
    const usableSettledCents =
      reportedSettledCents === null ? null : Math.min(reportedSettledCents, settledCeiling);
    const settledCents = checkout.settledTotalCents ?? usableSettledCents;
    const taxCents = checkout.taxCents ?? usableTaxCents;
    const contradictoryTax =
      (reportedTaxCents !== null && reportedTaxCents > (settledCents ?? checkout.totalCents)) ||
      (settledCents !== null && taxCents !== null && taxCents > settledCents);

    // A held checkout stops the percent plan's monthly close for its shop
    // (`closePricingMonth`). A later read of Stripe whose figures agree with
    // themselves and with the total already recorded clears the hold, taking
    // its tax over the clamp the contradictory delivery left (money-ai-03).
    // One still over the asked total stays held for a person.
    const cleanRead =
      reportedSettledCents !== null &&
      !reportedOverCeiling &&
      (!checkout.taxEnabled || reportedTaxCents !== null) &&
      (reportedTaxCents ?? 0) <= reportedSettledCents;
    const clearsReview =
      checkout.status === "completed" &&
      checkout.collectionNeedsReview &&
      cleanRead &&
      (checkout.settledTotalCents === null || checkout.settledTotalCents === reportedSettledCents);
    const updated =
      checkout.status === "completed"
        ? // A replay over an already-completed checkout still backfills a
          // settled total the original completion never had (an older webhook
          // payload, an internal repair run), so the repaired payment rows
          // below are written from Stripe's figure rather than the asked one.
          clearsReview ||
          (checkout.settledTotalCents === null && settledCents !== null) ||
          (checkout.taxCents === null && taxCents !== null) ||
          (contradictoryTax && !checkout.collectionNeedsReview)
          ? ((
              await tx
                .update(bookingCheckouts)
                .set(
                  clearsReview
                    ? {
                        settledTotalCents: reportedSettledCents,
                        taxCents: checkout.taxEnabled ? reportedTaxCents : checkout.taxCents,
                        collectionNeedsReview: false,
                      }
                    : {
                        settledTotalCents: settledCents,
                        taxCents,
                        collectionNeedsReview:
                          checkout.collectionNeedsReview || reportedOverCeiling || contradictoryTax,
                      },
                )
                .where(and(eq(bookingCheckouts.id, checkout.id), fareCheckout()))
                .returning()
            )[0] ?? null)
          : checkout
        : ((
            await tx
              .update(bookingCheckouts)
              .set({
                status: "completed",
                completedAt: nowDate(),
                settledTotalCents: settledCents,
                collectionNeedsReview: reportedOverCeiling || contradictoryTax,
                taxCents,
              })
              // Belt to the lock's braces: only a still-pending row completes.
              .where(
                and(
                  eq(bookingCheckouts.id, checkout.id),
                  eq(bookingCheckouts.status, "pending"),
                  fareCheckout(),
                ),
              )
              .returning()
          )[0] ?? null);
    if (!updated) {
      if (checkout.status === "pending") logPaidDisqualified(checkout, "no_longer_pending");
      return null;
    }
    await recordCheckoutCollection(tx, updated.shopId, updated.id);
    firstCompletion = checkout.status === "pending";

    const linked = await tx
      .select({
        bookingId: bookingCheckoutBookings.bookingId,
        tripCents: bookingCheckoutBookings.tripCents,
        gearCents: bookingCheckoutBookings.gearCents,
        passThroughCents: bookingCheckoutBookings.passThroughCents,
      })
      .from(bookingCheckoutBookings)
      // diveday:any-checkout-purpose: the links of a checkout already read as a fare
      .where(eq(bookingCheckoutBookings.checkoutId, checkout.id));

    // What each diver actually paid, not what they were quoted. The session's
    // asked total is the sum of these per-booking asks (trip fee + that
    // diver's own gear) — by construction the same figure as `totalCents` —
    // and the settled total is split back across them in proportion, so a
    // promo discount lands on everyone it discounted and gear money is
    // attributed to the diver who rented it (PAY-H1/H2).
    const askedCentsFor = (tripCents: number | null, gearCents: number, passThroughCents: number) =>
      (tripCents ?? checkout.amountPerDiverCents) + gearCents + passThroughCents;
    // The one figure every per-booking amount is derived from. Stripe's own
    // settled total whenever there is one; otherwise the most this session can
    // have captured, worked out locally (PAY-M3, `attributableTotalCents`).
    // Always a number, so a completion is never refused and never recorded as
    // zero for want of a settled figure.
    const attributableCents =
      updated.settledTotalCents ?? attributableTotalCents(updated) + (updated.taxCents ?? 0);
    const allocation = allocateSettledTotal(
      linked.map((row) => ({
        key: row.bookingId,
        askedCents: askedCentsFor(row.tripCents, row.gearCents, row.passThroughCents),
      })),
      attributableCents,
    );
    const taxAllocation = allocateSettledTotal(
      linked.map((row) => ({
        key: row.bookingId,
        askedCents: askedCentsFor(row.tripCents, row.gearCents, row.passThroughCents),
      })),
      updated.taxCents ?? 0,
    );
    // A diver's own self-service cancel/reschedule (docs ADR
    // 20260727-diver-self-service-cancel) can leave this exact session still
    // open and payable in another tab; if they complete it after cancelling,
    // the booking it was for no longer exists to be marked paid. Attributing
    // captured money to a cancelled booking would read as "this seat is paid
    // for" when there's no seat. That check now lives inside
    // `setBookingPaymentIfNotFinal` itself, re-verified under the same lock
    // that guards the write — a plain SELECT here, before that lock is
    // acquired, would leave the same race the lock exists to close (Codex
    // finding). (The checkout itself is still marked completed above, so a
    // retried webhook delivery doesn't reprocess it.)
    for (const { bookingId, gearCents } of linked) {
      await tx
        .update(bookingCheckoutBookings)
        // diveday:any-checkout-purpose: the links of a checkout already read as a fare
        .set({ taxCents: taxAllocation.get(bookingId) ?? 0 })
        .where(
          and(
            eq(bookingCheckoutBookings.checkoutId, checkout.id),
            eq(bookingCheckoutBookings.bookingId, bookingId),
          ),
        );
      await setBookingPaymentIfNotFinal(tx, {
        shopId: checkout.shopId,
        bookingId,
        // A deposit checkout clears the readiness gate as deposit_paid; the
        // balance is collected later (staff order or a full checkout).
        status: checkout.isDeposit ? "deposit_paid" : "paid",
        // This diver's share of `attributableCents` above. With no discount
        // that is exactly what they were asked for (the split of a total equal
        // to the sum of the asks returns each ask unchanged); with a discount
        // it is their share of what the session can actually have captured,
        // which is what a later refund may reverse.
        //
        // Every discount flavor is now covered on the no-`amount_total` branch:
        // a shop-wide code and a trip-scoped last-minute deal both snapshot the
        // percent they applied onto the checkout row at session-creation time
        // (`applied_discount_percent`), so neither can be mistaken for an
        // undiscounted session. The one remaining class is a row written before
        // that column existed and completed only now — no snapshot exists to
        // read, so it keeps the conservative pre-column answer rather than a
        // guessed one; see `attributableTotalCents`.
        amountCents:
          allocation.get(bookingId) ??
          askedCentsFor(
            linked.find((row) => row.bookingId === bookingId)?.tripCents ?? null,
            gearCents,
            linked.find((row) => row.bookingId === bookingId)?.passThroughCents ?? 0,
          ),
        currency: checkout.currency,
        provider: "stripe",
        providerRef: checkout.stripeSessionId,
        // What caused the transition, for the append-only money trail. A
        // replayed delivery re-runs this cascade on purpose (self-healing), so
        // the trail only appends when something actually changed — see
        // `setBookingPayment` (ADR 20260803-booking-payment-events).
        operation: "checkout_settled",
        receiptSource: { checkoutId: checkout.id },
      });
    }
    // One sale for the shop's books (batch 6 item 9, H-20261014-checkouts-reach-the-books): the whole
    // checkout as one receipt naming the party lead, never one per seat.
    // Keyed on the checkout, so the self-healing replay above sends nothing
    // twice.
    await enqueueCheckoutIntegrationEvent(tx, {
      shopId: updated.shopId,
      checkoutId: updated.id,
      eventType: "order.paid",
      idempotencyKey: checkoutPaidKey(updated.id),
    });
    return updated;
  });
  if (outcome) {
    outcome.firstCompletion = result !== null && firstCompletion;
    outcome.reportedOverCeiling = reportedOverCeiling;
  }
  return result;
}

/**
 * Settle a post-trip tip from Stripe's evidence, under the checkout's row lock.
 * Idempotent: a completed tip is returned unchanged. Unlike a fare, an
 * `expired` tip still settles — DiveDay never retires a tip locally, so
 * `expired` only ever repeats Stripe's word, and Stripe charging the card is
 * the later, truer one. The settled figure is Stripe's own `amount_total`,
 * never more than the amount the diver chose. The tip reaches the shop's books
 * as income on its own line in the same transaction (batch 6 item 9,
 * H-20261014-checkouts-reach-the-books).
 */
async function settleTipCheckout(
  tx: AppTransaction,
  checkout: BookingCheckout,
  settledTotalCents: number | null | undefined,
): Promise<BookingCheckout | null> {
  if (checkout.status === "completed") return checkout;
  const reported =
    typeof settledTotalCents === "number" &&
    Number.isInteger(settledTotalCents) &&
    settledTotalCents >= 0
      ? Math.min(settledTotalCents, checkout.totalCents)
      : checkout.totalCents;
  const [updated] = await tx
    .update(bookingCheckouts)
    .set({ status: "completed", completedAt: nowDate(), settledTotalCents: reported })
    .where(and(eq(bookingCheckouts.id, checkout.id), tipCheckout()))
    .returning();
  if (!updated) return null;
  await enqueueTipIntegrationEvent(tx, { shopId: updated.shopId, tipId: updated.id });
  return updated;
}

/**
 * Stripe reported this session's **delayed-notification payment failed**
 * (`checkout.session.async_payment_failed`, PAY-L1). Without this handler the
 * row sat `pending` forever: the session had already emitted
 * `checkout.session.completed` with `payment_status: "unpaid"` (which
 * deliberately settles nothing), the money then never arrived, and no later
 * event ever moved it — a permanent desync that kept offering the diver a dead
 * recovery link and kept the seat reading "awaiting payment" with nothing left
 * to await.
 *
 * Releases the pending state the way a failed payment should: `pending →
 * expired`, the existing terminal for "this local checkout is no longer
 * payable", plus `asyncPaymentFailedAt` recording *why* it is terminal. A
 * bank-debit-style payment that Stripe reports failed cannot be retried on the
 * same session, so the honest local state is the same one a timed-out session
 * gets; the timestamp is what keeps the two causes distinguishable without
 * teaching every consumer of `checkout_status` a new value (ADR
 * 20260803-async-payment-failed).
 *
 * **`booking_payments` is deliberately untouched.** An async payment that
 * never settled wrote no payment row in the first place — `markCheckoutPaid…`
 * is the only writer on this path and it never ran — so there is nothing to
 * release there, and writing `unpaid` would be the one thing that *could*
 * regress a booking a human had since marked paid or waived.
 *
 * Idempotent and state-machine-safe like its siblings, by the same mechanism
 * `markCheckoutExpiredBySessionId` uses: the update matches only a `pending`
 * row of the expected connected account, so a redelivery, a failure arriving
 * after a completion (`completed`), or one arriving after a local
 * disqualification (`expired`) all match nothing and return null. It can never
 * demote a settled checkout.
 */
export async function markCheckoutPaymentFailedBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a failed payment closes a fare or a tip alike
    .set({ status: "expired", asyncPaymentFailedAt: nowDate() })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, stripeSessionId),
        eq(bookingCheckouts.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/** A Stripe-expired session can no longer be paid; pending → expired, payments untouched. */
export async function markCheckoutExpiredBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: Stripe expiring a session closes a fare or a tip alike
    .set({ status: "expired" })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, stripeSessionId),
        eq(bookingCheckouts.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/**
 * The webhook-less fallback, mirroring refreshOrderStatus: when the diver
 * lands back on the confirmation page with a checkout still pending, ask
 * Stripe directly. Payment state comes from the API response alone — the
 * return URL proves nothing (anyone can type it).
 */
export async function refreshCheckoutFromStripe(
  db: AppDb,
  shopId: string,
  checkoutId: string,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select()
    .from(bookingCheckouts)
    // diveday:any-checkout-purpose: the fallback refresh serves the confirmation page's fare and the recap's tip
    .where(and(eq(bookingCheckouts.id, checkoutId), eq(bookingCheckouts.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  if (row.status !== "pending") return row;

  const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
  if (result.status !== "ok") return row;
  // The webhook-less fallback has to learn the same fact the webhook does: a
  // Customer id Stripe reports here is the only record erasure will ever get of
  // it (issue #1621). Recorded before the status branch so a session that ends
  // up expired still leaves the pointer behind.
  if (result.session.stripeCustomerId) {
    await recordCheckoutStripeCustomer(db, {
      stripeSessionId: row.stripeSessionId,
      stripeCustomerId: result.session.stripeCustomerId,
    });
  }
  if (sessionIsSettled(result.session)) {
    // The snapshot already carries Stripe's own settled total; pass it through
    // rather than dropping it, so this fallback path records the same money
    // the webhook path would have (PAY-H1/H2).
    return markCheckoutPaidBySessionId(
      db,
      row.stripeSessionId,
      undefined,
      result.session.amountTotalCents,
      result.session.taxAmountCents,
    );
  }
  if (result.session.stripeStatus === "expired") {
    return markCheckoutExpiredBySessionId(db, row.stripeSessionId);
  }
  return row;
}

/**
 * Re-reads Stripe for each of a shop's held fare checkouts in one currency and
 * hands its figures to the completion, which clears a hold Stripe's own read
 * now agrees with (`markCheckoutPaidBySessionId`). Run by the percent plan's
 * monthly close before it closes a month, because one held checkout stops that
 * shop's billing (evaluation 2026-12, money-ai-03). Returns how many stay held.
 */
export async function recheckCollectionReview(
  db: AppDb,
  shopId: string,
  currency: string,
  checkout: Pick<CheckoutProvider, "retrieveCheckoutSession">,
): Promise<number> {
  const held = await db
    .select({
      id: bookingCheckouts.id,
      stripeAccountId: bookingCheckouts.stripeAccountId,
      stripeSessionId: bookingCheckouts.stripeSessionId,
    })
    .from(bookingCheckouts)
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.currency, currency),
        eq(bookingCheckouts.collectionNeedsReview, true),
        fareCheckout(),
      ),
    )
    .orderBy(asc(bookingCheckouts.createdAt))
    .limit(25);
  let stillHeld = 0;
  for (const row of held) {
    const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
    if (result.status === "ok" && sessionIsSettled(result.session)) {
      await markCheckoutPaidBySessionId(
        db,
        row.stripeSessionId,
        row.stripeAccountId,
        result.session.amountTotalCents,
        result.session.taxAmountCents,
      );
      // Read back: a paid-after-close checkout's completion answers null either way.
      const [after] = await db
        .select({ held: bookingCheckouts.collectionNeedsReview })
        .from(bookingCheckouts)
        .where(and(eq(bookingCheckouts.id, row.id), fareCheckout()));
      if (after && !after.held) continue;
    }
    stillHeld += 1;
  }
  return stillHeld;
}
