import { and, eq, getViewSelectedFields, gt, inArray, isNull, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { countConsumedEntitlementsForBookings } from "@/db/money/dive-packages";
import {
  idempotencyKeyFor,
  releaseBookingCheckoutClaim,
  resolvePaymentOperation,
} from "@/db/money/payment-operations";
import { reserveDiscountUse } from "@/db/money/promo-caps";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTax,
} from "@/db/money/stripe-accounts";
import {
  checkoutProviderFromEnvironment,
  promotionProviderFromEnvironment,
} from "@/db/money/stripe-providers";
import type { BookingCheckout, Course, Trip } from "@/db/schema";
import { bookingPayments, bookings, courses, trips } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { seatHeld } from "@/db/trips/trips-queries";
import { groupHoldCheckoutDeadline } from "@/lib/bookings/group-holds";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { checkoutCharge, seatCheckoutCharge } from "@/lib/money/deposits";
import type { ShopCurrency } from "@/lib/money/money";
import { parsePassThroughFee, passThroughTotalCents } from "@/lib/money/pass-through-fee";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import { type CheckoutProvider, stripeLineDescription } from "@/lib/money/payments/checkout";
import type { PromotionProvider } from "@/lib/money/payments/promotions";
import { discountOffCents, type PromoDiscount, promoDiscountOf } from "@/lib/money/promo-codes";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { claimCheckoutAttempt, openCheckoutPage, type StartCheckoutOutcome } from "./open";
import { latestCheckoutForBookingIds } from "./reads";
import {
  CAPPED_SESSION_LIFETIME_MS,
  checkoutCoversExactly,
  hasPageFor,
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

async function checkoutTrip(db: AppDb, input: Pick<StartCheckoutInput, "shopId" | "tripId">) {
  const [tripRow] = await db
    .select({ trip: getViewSelectedFields(trips), course: courses })
    .from(trips)
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  return tripRow;
}

function chargeableGearLines(input: Pick<StartCheckoutInput, "bookingIds" | "gearLines">) {
  // Never trust a gear line for a booking outside this exact party, or a
  // non-positive amount — the caller composes these from a diver's own
  // checkbox selections, but this is the boundary that actually charges money.
  const validBookingIds = new Set(input.bookingIds);
  return (input.gearLines ?? []).filter(
    (line) => validBookingIds.has(line.bookingId) && line.amountCents > 0,
  );
}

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

const NO_CHARGE = { amountCents: 0, isDeposit: false, balanceDueCents: 0 } as const;

type CheckoutSeat = Awaited<ReturnType<typeof checkoutSeats>>[number];
type SeatCharges = Map<string, ReturnType<typeof seatCheckoutCharge>>;

/** What each seat owes for the trip, once the prepaid dives it has drawn come off. */
async function uncoveredTripCents(
  db: AppDb,
  input: Pick<StartCheckoutInput, "shopId" | "bookingIds">,
  seats: { rows: CheckoutSeat[]; charges: SeatCharges; plannedDives: number },
): Promise<Map<string, number>> {
  const consumedByBooking = await countConsumedEntitlementsForBookings(
    db,
    input.shopId,
    input.bookingIds,
  );
  return new Map(
    seats.rows.map((row) => {
      const seatCharge = seats.charges.get(row.id) ?? NO_CHARGE;
      // Only a diver's seat ever consumes a prepaid dive (`settlePackageCoverage`).
      const consumed = consumedByBooking.get(row.id) ?? 0;
      const uncovered = Math.max(0, seats.plannedDives - consumed);
      const tripCents = Math.ceil((seatCharge.amountCents * uncovered) / seats.plannedDives);
      return [row.id, tripCents] as const;
    }),
  );
}

async function anySeatAlreadySettled(
  db: AppDb,
  input: Pick<StartCheckoutInput, "shopId" | "bookingIds">,
): Promise<boolean> {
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
  return settledRows.length > 0;
}

/** The one promotion this attempt applies, with what it takes off, or null. */
function promoToApply(input: StartCheckoutInput) {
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
  return resolvedPromo && promoDiscount ? { ...resolvedPromo, promoDiscount } : null;
}

type AppliedPromo = NonNullable<ReturnType<typeof promoToApply>>;

type TripLine = {
  cents: number;
  participantType: ParticipantType;
  isDeposit: boolean;
  quantity: number;
};

// One Stripe line per (amount, kind of seat, deposit-or-fare): two divers at
// the same figure share a line, a snorkeler at the same figure does not.
function groupTripLines(
  rows: CheckoutSeat[],
  tripCentsByBooking: Map<string, number>,
  seatCharges: SeatCharges,
): TripLine[] {
  const tripLines = new Map<string, TripLine>();
  for (const row of rows) {
    const cents = tripCentsByBooking.get(row.id) ?? 0;
    if (cents <= 0) continue;
    const isDeposit = (seatCharges.get(row.id) ?? NO_CHARGE).isDeposit;
    const key = `${cents}:${row.participantType}:${isDeposit}`;
    const line = tripLines.get(key);
    if (line) line.quantity += 1;
    else
      tripLines.set(key, { cents, participantType: row.participantType, isDeposit, quantity: 1 });
  }
  return [...tripLines.values()];
}

/** Hold one use of the promotion for this attempt, or fail the attempt and give its claim back. */
async function holdPromoUse(
  db: AppDb,
  input: Pick<StartCheckoutInput, "shopId" | "bookingIds">,
  attempt: { intentId: string; appliedPromo: AppliedPromo; holdExpiresAt: Date | undefined },
): Promise<
  | { ok: true; expiresAt: Date | undefined }
  | { ok: false; reason: "promo_used_up" | "checkout_unavailable" }
> {
  const { intentId, appliedPromo, holdExpiresAt } = attempt;
  const now = nowDate();
  const reservation = await reserveDiscountUse(db, {
    shopId: input.shopId,
    source: appliedPromo.source,
    promoId: appliedPromo.id,
    intentId,
    now,
  });
  if (reservation === "used_up" || reservation === "not_reserved") {
    await resolvePaymentOperation(db, intentId, {
      status: "failed",
      errorMessage:
        reservation === "used_up"
          ? "promotion redemption cap reached"
          : "promotion reservation not held",
    });
    await releaseBookingCheckoutClaim(db, input.bookingIds, intentId);
    return {
      ok: false,
      reason: reservation === "used_up" ? "promo_used_up" : "checkout_unavailable",
    };
  }
  // An abandoned page holds a capped code's use until it expires, so it
  // expires in minutes rather than Stripe's default day.
  const expiresAt =
    reservation === "reserved"
      ? new Date(
          Math.min(
            holdExpiresAt?.getTime() ?? Infinity,
            now.getTime() + CAPPED_SESSION_LIFETIME_MS,
          ),
        )
      : holdExpiresAt;
  return { ok: true, expiresAt };
}

/** A one-off coupon worth the promotion's share of the discountable lines, so the third party's fee stays whole. */
async function passThroughSafeCoupon(
  promotions: PromotionProvider,
  input: Pick<StartCheckoutInput, "shopId" | "tripId">,
  discount: {
    stripeAccountId: string;
    currency: ShopCurrency;
    intentId: string;
    appliedPromo: AppliedPromo;
    discountableCents: number;
  },
): Promise<string | undefined> {
  const { stripeAccountId, currency, intentId, appliedPromo, discountableCents } = discount;
  const passThroughDiscountGuard = await promotions.createSessionDiscount({
    stripeAccountId,
    amountOffCents: discountOffCents(discountableCents, appliedPromo.promoDiscount),
    currency,
    name: appliedPromo.code,
    idempotencyKey: idempotencyKeyFor(intentId),
  });
  if (passThroughDiscountGuard.status === "created") return passThroughDiscountGuard.stripeCouponId;
  // Falling back to the percent code is no worse than refusing the booking:
  // the shop absorbs the fee's share of the discount that once. Logged.
  log("checkout.pass_through_discount_unavailable", "warn", {
    shopId: input.shopId,
    tripId: input.tripId,
    reason: passThroughDiscountGuard.status,
  });
  return undefined;
}

/** Every line Stripe shows the diver: the seats, their gear, then the third party's fee. */
function sessionLineItems(
  input: Pick<StartCheckoutInput, "describeLine" | "bookingIds">,
  lines: {
    tripTitle: string;
    tripLines: TripLine[];
    gearLines: NonNullable<StartCheckoutInput["gearLines"]>;
    passThroughFee: ReturnType<typeof parsePassThroughFee>;
  },
) {
  const { tripTitle, tripLines, gearLines, passThroughFee } = lines;
  return [
    ...tripLines.map((line) => ({
      description: stripeLineDescription(
        input.describeLine({
          isDeposit: line.isDeposit,
          tripTitle,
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
  ];
}

/** Each seat's own charge, and the one figure the checkout row quotes per diver. */
function priceSeats(trip: Trip, course: Course | null, rows: CheckoutSeat[]) {
  // Each seat is charged for what it is (ADR 20261007-participant-types): a
  // diver the trip's own fare, a snorkeler or a rider their own price. A seat
  // whose type this departure names no price for is charged nothing here.
  const seatCharges: SeatCharges = new Map(
    rows.map((row) => [row.id, seatCheckoutCharge(trip, course, row.participantType)]),
  );
  // `amount_per_diver_cents` stays the diver charge (or the first priced seat's); each seat's figure is on its row.
  const charge =
    checkoutCharge(trip, course) ?? [...seatCharges.values()].find((c) => c !== null) ?? NO_CHARGE;
  return { seatCharges, charge, anySeatPriced: [...seatCharges.values()].some((c) => c !== null) };
}

/** The open page these seats already have, when it still quotes this charge; a stale one is retired instead. */
async function reusableCheckout(
  db: AppDb,
  input: Pick<StartCheckoutInput, "shopId" | "bookingIds" | "customerEmail">,
  current: Parameters<typeof stillQuotesCurrentCharge>[1],
): Promise<BookingCheckout | null> {
  const existing = await latestCheckoutForBookingIds(db, input.shopId, input.bookingIds);
  if (
    existing?.status === "pending" &&
    // A pending row without a page is not reusable: erasure nulls `checkout_url`.
    hasPageFor(existing, input.customerEmail) &&
    existing.expiresAt > nowDate() &&
    (await checkoutCoversExactly(db, input.shopId, existing.id, input.bookingIds))
  ) {
    // Reused only at the same figure (PAY-L2): Stripe sessions keep their amounts for life.
    if (stillQuotesCurrentCharge(existing, current)) return existing;
    // Retire the stale row first, even if Stripe then fails; `markCheckoutPaidBySessionId` refuses non-`pending` rows.
    await retireStaleCheckout(db, existing);
  }
  return null;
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
  if (!account || !canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const { stripeAccountId } = account;

  const tripRow = await checkoutTrip(db, input);
  if (!tripRow || tripRow.trip.isRehearsal) return { ok: false, reason: "invalid" };
  const shop = await getShopById(db, input.shopId);
  const passThroughFee = parsePassThroughFee(shop?.passThroughFee);
  const bookingRows = await checkoutSeats(db, input);
  if (bookingRows.length !== input.bookingIds.length) return { ok: false, reason: "invalid" };
  const holdExpiresAt = groupHoldCheckoutDeadline(
    bookingRows.map((seat) => seat.groupHoldUntil),
    nowDate(),
  );

  const { seatCharges, charge, anySeatPriced } = priceSeats(
    tripRow.trip,
    tripRow.course,
    bookingRows,
  );
  // A zero-priced trip can still have a real third-party fee to collect. In
  // that case the fee is the checkout's only line; a truly free, fee-free
  // booking still falls back to the ordinary no-payment flow.
  if (!anySeatPriced && !passThroughFee) return { ok: false, reason: "unpriced" };
  const amountPerDiverCents = charge.amountCents;
  // The shop's currency (ADR 20260731-shop-currency), minor units straight to Stripe.
  const currency = await getShopCurrency(db, input.shopId);
  const tax = await getShopTax(db, input.shopId);

  const tripCentsByBooking = await uncoveredTripCents(db, input, {
    rows: bookingRows,
    charges: seatCharges,
    plannedDives: tripRow.trip.plannedDives,
  });

  // Never charge a seat already paid or partly refunded: this boundary asks for itself.
  if (await anySeatAlreadySettled(db, input)) return { ok: false, reason: "already_paid" };

  const gearLines = chargeableGearLines(input);
  const gearCentsByBooking = new Map(gearLines.map((line) => [line.bookingId, line.amountCents]));
  const gearTotalCents = gearLines.reduce((sum, line) => sum + line.amountCents, 0);

  const appliedPromo = promoToApply(input);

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
  const tripLines = groupTripLines(bookingRows, tripCentsByBooking, seatCharges);

  const reusable = await reusableCheckout(db, input, {
    amountPerDiverCents,
    totalCents,
    isDeposit: charge.isDeposit,
    ...tax,
    passThroughCents,
    appliedDiscountPercent,
    appliedDiscountCents,
    promoResolved: input.promotionCode !== undefined,
  });
  if (reusable) return { ok: true, checkout: reusable, reused: true };

  if (holdExpiresAt === null) return { ok: false, reason: "hold_checkout_window" };

  const claim = await claimCheckoutAttempt(db, input);
  if (!claim.ok) return claim;
  const { intentId } = claim;

  // A promotion never discounts the pass-through fee: computed here as a fixed amount over the discountable lines.
  const guardsPassThrough = passThroughCents > 0 && discountableCents > 0;
  // The local ledger owns a capped code's uses on every path: reserve one under the code's lock before Stripe
  // (layer-7 security review).
  let cappedSessionExpiresAt: Date | undefined = holdExpiresAt;
  if (appliedPromo) {
    const held = await holdPromoUse(db, input, { intentId, appliedPromo, holdExpiresAt });
    if (!held.ok) return held;
    cappedSessionExpiresAt = held.expiresAt;
  }
  const promotionCouponId =
    appliedPromo && guardsPassThrough
      ? await passThroughSafeCoupon(promotions, input, {
          stripeAccountId,
          currency,
          intentId,
          appliedPromo,
          discountableCents,
        })
      : undefined;

  const offBase = promotionCouponId ? discountableCents : totalCents;
  const discountOff = takenOff(appliedPromo?.promoDiscount ?? null, offBase);

  return openCheckoutPage(db, checkout, {
    intentId,
    session: {
      stripeAccountId,
      currency,
      lineItems: sessionLineItems(input, {
        tripTitle: tripRow.trip.title,
        tripLines,
        gearLines,
        passThroughFee,
      }),
      customerEmail: input.customerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      promotionCouponId,
      expiresAt: cappedSessionExpiresAt,
      // One or the other, never both: Stripe reads a session's `discounts` as a
      // list and would happily apply two.
      promotionCode: promotionCouponId ? undefined : input.promotionCode,
      ...tax,
    },
    quote: {
      shopId: input.shopId,
      tripId: input.tripId,
      amountPerDiverCents,
      totalCents,
      passThroughCents,
      isDeposit: charge.isDeposit,
      // One deal is ever recorded: if a trip deal is what Stripe applied,
      // the shop-wide code was not spent and has no redemption to record
      // against it.
      dealId: appliedPromo?.source === "trip" ? appliedPromo.id : (input.shopPromo?.id ?? null),
      promoCode: appliedPromo?.code ?? input.shopPromo?.code ?? null,
      appliedDiscountPercent,
      appliedDiscountCents,
      discountOffCents: discountOff,
    },
    seats: input.bookingIds.map((bookingId) => ({
      bookingId,
      tripCents: tripCentsByBooking.get(bookingId) ?? 0,
      gearCents: gearCentsByBooking.get(bookingId) ?? 0,
      passThroughCents: passThroughFee?.amountCents ?? 0,
    })),
  });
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
