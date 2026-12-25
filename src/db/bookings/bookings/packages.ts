import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  consumeEntitlementsForBooking,
  listSpendableEntitlements,
  releaseEntitlementsForBooking,
} from "@/db/money/dive-packages";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { heldForExtrasAlone } from "@/db/money/seat-fare";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { releaseTripCreditForBooking } from "@/db/money/trip-credit-release";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  includingDeleted,
  tripsWithDeleted,
} from "@/db/schema";
import { isDiver, type ParticipantType } from "@/lib/bookings/participant-types";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";

function moneyOn(seat: BookingPayment) {
  const { amountCents, manualHeldCents, currency, provider, providerRef, method } = seat;
  return { amountCents, manualHeldCents, currency, provider, providerRef, method };
}

export async function settlePackageCoverage(
  tx: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    bookingId: string;
    identityUnconfirmed: boolean;
    /**
     * A rehearsal spends nothing (ADR 20261012-rehearsal-departures): its seats
     * are test divers, and a regular who helps on training day keeps the dives
     * they paid for.
     */
    trip: { courseId: string | null; plannedDives: number; isRehearsal: boolean };
    /**
     * A package is prepaid **dives**. A snorkeler's or a rider's seat dives
     * nothing, so it spends none of the holder's: a regular who brings their
     * partner along to ride must not find two of their own dives gone.
     */
    participantType: ParticipantType;
  },
) {
  if (input.identityUnconfirmed || !isDiver(input.participantType) || input.trip.isRehearsal) {
    return [];
  }
  const spendable = await listSpendableEntitlements(tx, input.shopId, input.personId);
  if (spendable.length === 0) return [];
  const seat = { shopId: input.shopId, bookingId: input.bookingId };
  const before = await getBookingPayment(tx, input.shopId, input.bookingId);
  const holdsMoney = isCapturedPaymentStatus(before?.status);
  if (before?.status === "waived") return [];
  if (holdsMoney && !(await heldForExtrasAlone(tx, seat))) return [];
  const spent = await consumeEntitlementsForBooking(tx, {
    shopId: input.shopId,
    personId: input.personId,
    bookingId: input.bookingId,
    trip: input.trip,
  });
  if (spent.length === input.trip.plannedDives) {
    const paidByDives = {
      amountCents: 0,
      currency: await getShopCurrency(tx, input.shopId),
      provider: "dive_package",
      providerRef: spent[0]?.id ?? null,
    };
    await setSeatSource(tx, {
      ...(before && holdsMoney ? moneyOn(before) : paidByDives),
      ...seat,
      source: { from: "dive_package" },
      status: "paid",
      operation: "package_consumed",
    });
  }
  return spent;
}

/** Shared cancellation/blow-out release; package-only payment is reset too. */
export async function releasePackageCoverageForBooking(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
  releasePromotionalCredit = true,
) {
  // Promotional value is restored independently; it is never a package tank or a cash refund.
  if (releasePromotionalCredit) await releaseTripCreditForBooking(tx, shopId, bookingId, true);
  const released = await releaseEntitlementsForBooking(tx, shopId, bookingId);
  if (released.length === 0) return released;
  const [payment] = await tx
    .select()
    .from(bookingPayments)
    .where(and(eq(bookingPayments.shopId, shopId), eq(bookingPayments.bookingId, bookingId)))
    .limit(1);
  if (payment?.provider === "dive_package") {
    await setSeatSource(tx, {
      source: { from: "dive_package" },
      shopId,
      bookingId,
      status: "unpaid",
      amountCents: null,
      currency: payment.currency,
      provider: null,
      providerRef: null,
      operation: "package_released",
    });
  } else if (payment?.status === "paid" && (await heldForExtrasAlone(tx, { shopId, bookingId }))) {
    await setSeatSource(tx, {
      ...moneyOn(payment),
      source: { from: "dive_package" },
      shopId,
      bookingId,
      status: "deposit_paid",
      operation: "package_released",
    });
  }
  return released;
}

async function callOffReturnedDives(
  tx: DbExecutor,
  seat: { shopId: string; bookingId: string; calledOffAt?: Date | null },
): Promise<boolean> {
  const { shopId, bookingId, calledOffAt } = seat;
  const [newest] = await tx
    .select({
      operation: bookingPaymentEvents.operation,
      occurredAt: bookingPaymentEvents.occurredAt,
    })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, bookingId),
        inArray(bookingPaymentEvents.operation, ["package_consumed", "package_released"]),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq));
  return (
    calledOffAt != null &&
    newest !== undefined &&
    (newest.operation === "package_consumed" || newest.occurredAt >= calledOffAt)
  );
}

/**
 * The prepaid dives the flag withheld, spent now that the shop has said who
 * this seat belongs to.
 *
 * `settlePackageCoverage` returns empty under an unconfirmed identity, and
 * that refusal used to be the end of it: nothing re-ran when the flag came
 * off, so the seat stayed unpaid and the ten-dive regular was asked for money
 * on a departure their package covers: every spelled-right name match at the
 * counter since (`dive-domain-expert`, the RFH-07 layer).
 *
 * Inside the confirm's own transaction, for the reason `createBookingRecord`
 * states at its own call: the claim has to be serialised with the row it
 * belongs to, or two taps read the same unused dive and both take it.
 *
 * **Only onto a seat nothing has settled yet.** A booking already carrying a
 * payment — cash taken at the desk, a card, a waived fare — would otherwise
 * spend the diver's dives *on top of* what they already handed over and
 * overwrite the record that they did; handing that money back needs a refund
 * path this does not have. A cancelled seat is skipped for the
 * plainer reason that the action takes a booking id from the form and a
 * cancelled row can still carry the flag: nobody's package pays for a seat
 * that is off the roster.
 */
export async function settleConfirmedPackageCoverage(
  tx: DbExecutor,
  input: { shopId: string; bookingId: string; personId: string; calledOffAt?: Date | null },
) {
  const payment = await getBookingPayment(tx, input.shopId, input.bookingId);
  if (
    payment?.status === "refunded" &&
    !(await callOffReturnedDives(tx, input)) &&
    !(await heldForExtrasAlone(tx, input))
  )
    return;
  const [row] = await tx
    .select({
      status: bookings.status,
      participantType: bookings.participantType,
      courseId: tripsWithDeleted.courseId,
      plannedDives: tripsWithDeleted.plannedDives,
      isRehearsal: tripsWithDeleted.isRehearsal,
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!row || row.status === "cancelled") return;
  await settlePackageCoverage(tx, {
    shopId: input.shopId,
    personId: input.personId,
    bookingId: input.bookingId,
    identityUnconfirmed: false,
    trip: row,
    participantType: row.participantType,
  });
}
