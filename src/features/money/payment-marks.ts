/** One read per departure of what the roster's Paid mark shows; the owed figure is what the field opens holding. */

import { and, asc, eq, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import {
  seatBalanceOwedCentsFromJoinedRow,
  seatListPriceCentsFromJoinedRow,
} from "@/db/bookings/seat-balance";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import { bookingPaymentsFor, setSeatSource } from "@/db/money/payments";
import { paidOnlyExtras, paidTowardFareCents } from "@/db/money/seat-fare";
import { asBoolean } from "@/db/platform/sql-values";
import type { BookingPayment } from "@/db/schema/index";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  courses,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled, tripRosterOrder, tripRosterWhere } from "@/db/trips/trips";
import { centsOrZero } from "@/lib/money/cents";
import { depositAmountUnrecorded } from "@/lib/money/deposits";
import type { ShopCurrency } from "@/lib/money/money";

import {
  addsToHeldMoney,
  handMoneyAfterMark,
  type ManualPaymentMethodCode,
  type PartyShare,
  splitPartyPayment,
} from "@/lib/money/payment-marks";

export type PaymentMarkFacts = {
  /** The shop's currency: what an amount typed into the mark is read in. */
  shopCurrency: string;
  paymentEntryId?: string | null;
  paymentCurrency?: string | null;
  onlineHeldCents?: number | null;
  everPaidOnline?: boolean;
  handHeldCents?: number;
  /** What the seat still owes, or null when it owes nothing or names no price. */
  balanceOwedCents: number | null;
  depositUnrecorded: boolean;
  balancePaid?: boolean;
  paidOnlyExtras?: boolean;
  seatPriceCents: number | null;
  /** The last hand mark that recorded money, while it is the seat's current state. */
  mark: {
    amountCents: number;
    currency: string;
    method: ManualPaymentMethodCode;
    /** The staffer who marked it, or null once their record is gone. */
    recordedByName: string | null;
  } | null;
};

/** The staffer who recorded a hand mark: `people` again, beside the seat's own person. */
const markRecorder = alias(includingRemoved(peopleWithRemoved), "payment_mark_recorder");

const markColumns = {
  participantType: bookings.participantType,
  trip: {
    priceCents: tripsWithDeleted.priceCents,
    snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
    riderPriceCents: tripsWithDeleted.riderPriceCents,
  },
  courseTitle: courses.title,
  coursePriceCents: courses.priceCents,
  courseELearningPriceCents: courses.eLearningPriceCents,
  paymentEntryId: bookingPayments.id,
  paymentStatus: bookingPayments.status,
  paymentAmountCents: bookingPayments.amountCents,
  paidTowardFareCents,
  paidOnlyExtras,
  paymentHandHeldCents: bookingPayments.handHeldCents,
  paymentAlsoByHand: bookingPayments.alsoByHand,
  paymentProvider: bookingPayments.provider,
  paymentCurrency: bookingPayments.currency,
  paymentMethod: bookingPayments.method,
  recordedByName: markRecorder.fullName,
  shopCurrency: shops.currency,
  everPaidOnline:
    sql`exists (select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.bookingId} = ${bookings.id} and ${bookingPaymentEvents.shopId} = ${bookings.shopId} and ${bookingPaymentEvents.provider} = 'stripe')`.mapWith(
      asBoolean,
    ),
  depositCameFirst:
    sql`exists (select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.bookingId} = ${bookings.id} and ${bookingPaymentEvents.shopId} = ${bookings.shopId} and ${bookingPaymentEvents.status} = 'deposit_paid')`.mapWith(
      asBoolean,
    ),
};

type MarkRow = {
  participantType: (typeof bookings.$inferSelect)["participantType"];
  trip: {
    priceCents: number | null;
    snorkelerPriceCents: number | null;
    riderPriceCents: number | null;
  };
  courseTitle: string | null;
  coursePriceCents: number | null;
  courseELearningPriceCents: number | null;
  paymentEntryId?: string | null;
  paymentStatus: (typeof bookingPayments.$inferSelect)["status"] | null;
  paymentAmountCents: number | null;
  paidTowardFareCents: number | null;
  paidOnlyExtras: boolean;
  paymentHandHeldCents: number | null;
  paymentAlsoByHand: boolean | null;
  paymentProvider?: string | null;
  paymentCurrency: string | null;
  paymentMethod: ManualPaymentMethodCode | null;
  recordedByName: string | null;
  shopCurrency: string;
  depositCameFirst?: boolean;
  everPaidOnline?: boolean;
};

function markFacts(row: MarkRow): PaymentMarkFacts {
  return {
    paidOnlyExtras: row.paidOnlyExtras,
    everPaidOnline: row.everPaidOnline === true,
    balancePaid: row.paymentStatus === "paid" && row.depositCameFirst === true,
    shopCurrency: row.shopCurrency,
    paymentEntryId: row.paymentEntryId ?? null,
    paymentCurrency: row.paymentCurrency,
    handHeldCents: centsOrZero(row.paymentHandHeldCents),
    onlineHeldCents:
      row.paymentAlsoByHand || row.paymentProvider === "stripe"
        ? centsOrZero(row.paymentAmountCents) - centsOrZero(row.paymentHandHeldCents)
        : 0,
    balanceOwedCents: seatBalanceOwedCentsFromJoinedRow(
      row.paidOnlyExtras ? { ...row, paymentStatus: "deposit_paid" } : row,
    ),
    depositUnrecorded: depositAmountUnrecorded({
      status: row.paymentStatus,
      amountCents: row.paymentAmountCents,
    }),
    seatPriceCents: seatListPriceCentsFromJoinedRow(row),
    mark:
      row.paymentMethod && row.paymentAmountCents !== null && row.paymentCurrency
        ? {
            amountCents: centsOrZero(row.paymentHandHeldCents),
            currency: row.paymentCurrency,
            method: row.paymentMethod,
            recordedByName: row.recordedByName,
          }
        : null,
  };
}

/**
 * Shop-scoped on every table it touches, like `getOrderBookingContext`, whose
 * price arithmetic this shares (`seatListPriceCents`, `seatBalanceOwedCents`).
 * Called with a departure the page has already resolved for this shop.
 */
export async function paymentMarkFactsForTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<Map<string, PaymentMarkFacts>> {
  const rows = await db
    .select({ bookingId: bookings.id, ...markColumns })
    .from(bookings)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(courses, and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .leftJoin(
      markRecorder,
      and(eq(markRecorder.id, bookingPayments.recordedByPersonId), eq(markRecorder.shopId, shopId)),
    )
    .where(and(eq(bookings.tripId, tripId), eq(bookings.shopId, shopId)));
  return new Map(rows.map((row) => [row.bookingId, markFacts(row)]));
}

/** `getTripRoster`'s seats with `paymentMarkFactsForTrip`'s facts, in one statement. */
export async function getTripRosterWithPaymentMarks(db: AppDb, shopId: string, tripId: string) {
  const rows = await db
    .select({
      booking: bookings,
      person: peopleWithRemoved,
      checkedIn: seatCheckedIn,
      ...markColumns,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(courses, and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .leftJoin(
      markRecorder,
      and(eq(markRecorder.id, bookingPayments.recordedByPersonId), eq(markRecorder.shopId, shopId)),
    )
    .where(tripRosterWhere(shopId, tripId))
    .orderBy(...tripRosterOrder);
  return {
    roster: rows.map(({ booking, person, checkedIn }) => ({ booking, person, checkedIn })),
    paymentMarksByBooking: new Map(rows.map((row) => [row.booking.id, markFacts(row)])),
  };
}

type PartyShareLine = PartyShare & { personName: string };

export type PartySplitRead =
  | { kind: "split"; shares: PartyShareLine[]; unspentCents: number; owedCents: number }
  | { kind: "over"; owedCents: number }
  | { kind: "nothing_owed" }
  | { kind: "refused" }
  | { kind: "not_found" };

type SeatPayments = Map<string, BookingPayment & { paidOnlyExtras: boolean }>;

type PartyInput = { shopId: string; tripId: string; leadBookingId: string; amountCents: number };

/**
 * Read once for both the preview and the write, so what is shown is what is written. `lock` takes
 * the seats' row locks in id order, so two parties' marks cannot wait on each other.
 */
async function readPartySplit(
  db: DbExecutor,
  input: PartyInput,
  lock: boolean,
): Promise<
  | (Extract<PartySplitRead, { kind: "split" }> & {
      payments: SeatPayments;
    })
  | Exclude<PartySplitRead, { kind: "split" }>
> {
  const query = db
    .select({ id: bookings.id, personName: peopleWithRemoved.fullName })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        seatNotCancelled,
        or(
          eq(bookings.id, input.leadBookingId),
          eq(bookings.partyLeadBookingId, input.leadBookingId),
        ),
      ),
    )
    .orderBy(asc(bookings.id));
  const seats = lock ? await lockSeatRows(query, { of: bookings }) : await query;
  const lead = seats.find((seat) => seat.id === input.leadBookingId);
  if (!lead) return { kind: "not_found" };
  // The lead's own seat first, then the party by name (and id, for two of a
  // name), so the same payment always lands the same way.
  const inOrder = [
    lead,
    ...seats
      .filter((seat) => seat.id !== lead.id)
      .sort((a, b) => a.personName.localeCompare(b.personName, "en") || a.id.localeCompare(b.id)),
  ];
  const facts = await paymentMarkFactsForTrip(db, input.shopId, input.tripId);
  const paid = await bookingPaymentsFor(
    db,
    input.shopId,
    inOrder.map((seat) => seat.id),
  );
  const payments: SeatPayments = new Map(
    [...paid].map(([seatId, payment]) => [
      seatId,
      { ...payment, paidOnlyExtras: facts.get(seatId)?.paidOnlyExtras === true },
    ]),
  );
  const split = splitPartyPayment(
    input.amountCents,
    inOrder.map((seat) => {
      const payment = payments.get(seat.id);
      return {
        bookingId: seat.id,
        owedCents: facts.get(seat.id)?.balanceOwedCents ?? null,
        handMarkRefused: payment != null && payment.provider !== null && !addsToHeldMoney(payment),
      };
    }),
  );
  if (split.kind === "over") return { kind: "over", owedCents: split.owedCents };
  if (split.kind === "nothing_owed") return { kind: "nothing_owed" };
  if (split.kind === "refused") return { kind: "refused" };
  const names = new Map(inOrder.map((seat) => [seat.id, seat.personName]));
  return {
    kind: "split",
    shares: split.shares.map((share) => ({
      ...share,
      personName: names.get(share.bookingId) ?? "",
    })),
    unspentCents: split.unspentCents,
    owedCents: split.unspentCents + split.shares.reduce((sum, share) => sum + share.amountCents, 0),
    payments,
  };
}

/** The split a party payment would make, without making it: the roster's preview before the confirm. */
export async function previewPartyPayment(
  db: DbExecutor,
  input: PartyInput,
): Promise<PartySplitRead> {
  const read = await readPartySplit(db, input, false);
  if (read.kind !== "split") return read;
  const { payments: _payments, ...split } = read;
  return split;
}

/** `changed`: the party owes something other than what the preview showed (a payment or a cancel landed in between), so nothing was written. */
export type PartyPaidResult = PartySplitRead | { kind: "changed" };

/**
 * One transaction, so the party is paid whole or not at all. The split comes from the database,
 * never the browser. The write is additive, so `expectedOwedCents` must match the owed total read
 * under the row locks, or nothing is written and the answer is `changed`.
 */
export async function markPartyPaid(
  db: AppDb,
  input: PartyInput & {
    method: ManualPaymentMethodCode;
    currency: ShopCurrency;
    recordedByPersonId: string;
    expectedOwedCents: number;
  },
): Promise<PartyPaidResult> {
  return db.transaction(async (tx) => {
    const read = await readPartySplit(tx, input, true);
    if (read.kind === "nothing_owed" && input.expectedOwedCents > 0) return { kind: "changed" };
    if (read.kind !== "split") return read;
    if (read.owedCents !== input.expectedOwedCents) return { kind: "changed" };
    const { payments, ...result } = read;
    for (const share of result.shares) {
      const current = payments.get(share.bookingId) ?? null;
      const status = share.settles ? "paid" : "deposit_paid";
      // A party payment adds to a hand deposit; replacing it would erase cash the shop holds.
      const { holds, method } = handMoneyAfterMark(current, {
        kind: "money",
        amountCents: share.amountCents,
        method: input.method,
      });
      const { provider = null, providerRef = null } =
        current && addsToHeldMoney(current) ? current : {};
      const saved = await setSeatSource(tx, {
        source: { from: "hand", holds },
        shopId: input.shopId,
        bookingId: share.bookingId,
        status,
        currency: input.currency,
        provider,
        providerRef,
        method,
        recordedByPersonId: input.recordedByPersonId,
      });
      if (!saved) throw new Error("party payment: a locked seat refused its own write");
      await recordShopActivityWithin(tx, {
        shopId: input.shopId,
        actorPersonId: input.recordedByPersonId,
        write: { code: "party_marked_paid", bookingId: share.bookingId },
      });
    }
    return result;
  });
}
