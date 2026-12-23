/**
 * **A seat a diver paid for online, as the Money ledger lists it**.
 *
 * Online booking payments live on `booking_checkouts`, one Stripe session per
 * party, and `booking_checkout_bookings`, one row per seat it paid for. The
 * Orders ledger and its CSV read `orders` alone, so the shop's main revenue
 * stream was missing from the page titled Money while Reports counted it. This
 * module is the seat half of that ledger: one entry per seat of every
 * completed checkout, on the day the money arrived, with the diver who holds
 * the seat and the departure it is for.
 *
 * **A seat's share is the settlement split by what each seat was asked**, the
 * rule `markCheckoutPaidBySessionId` already uses when it marks each booking
 * paid (src/db/money/checkouts/): `(trip share or the per-diver amount) + gear +
 * pass-through`, over the same sum across the checkout. A refund is recorded
 * against the whole checkout, so it comes off each seat in the same
 * proportion. Rounded per seat, so a party's seats can sum to a cent either
 * side of the charge; the CSV carries the charge itself on the first seat.
 *
 * Shop-scoped on every table it reads, each join on its own `shop_id`.
 */

import { and, eq, gte, ilike, inArray, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { seatBalanceOwedCentsFromJoinedRow } from "@/db/bookings/seat-balance";
import type { DbExecutor } from "@/db/client";
import { paidTowardFareCents } from "@/db/money/seat-fare";
import { personNameMatch } from "@/db/people/person-search";
import { asInstant, asInteger, asOneOf, asText } from "@/db/platform/sql-values";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  courses,
  fareCheckouts,
  includingDeleted,
  includingRemoved,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import { seatHeld } from "@/db/trips/trips-queries";
import { depositAmountUnrecorded } from "@/lib/money/deposits";
import { containsPattern } from "@/lib/platform/like-pattern";
import type { ShopOrderFilter } from "./orders";

export const LEDGER_ENTRY_KINDS = ["order", "seat"] as const;

/** What this seat was asked, the weight its share of the charge is split by. */
const seatAskedCents = sql`(coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents}) + ${checkoutBookingsOfEitherPurpose.gearCents} + ${checkoutBookingsOfEitherPurpose.passThroughCents})`;

/** What every seat of this seat's checkout was asked together. */
const checkoutAskedCents = sql`(select sum(coalesce(seat.trip_cents, ${fareCheckouts.amountPerDiverCents}) + seat.gear_cents + seat.pass_through_cents) from booking_checkout_bookings seat where seat.checkout_id = ${fareCheckouts.id})`;

/** What the checkout took: Stripe's settled figure, or the asked total plus any tax added on top. */
const checkoutChargedCents =
  sql`coalesce(${fareCheckouts.settledTotalCents}, ${fareCheckouts.totalCents} + case when ${fareCheckouts.taxInclusive} then 0 else coalesce(${fareCheckouts.taxCents}, 0) end)`.mapWith(
    asInteger,
  );

/** `cents` split to this seat by its asked share; zero when the checkout asked nothing. */
function seatShare(cents: SQL): SQL<number> {
  return sql`coalesce(round(${cents} * ${seatAskedCents}::numeric / nullif(${checkoutAskedCents}, 0)), 0)::int`.mapWith(
    asInteger,
  );
}

/** What this seat still holds after refunds: what the ledger's day subtotal adds. */
const seatNetCents = seatShare(sql`(${checkoutChargedCents} - ${fareCheckouts.refundedCents})`);

/**
 * The status word a seat payment reads under, in the orders' own vocabulary
 * so the ledger's status filter means one thing for both: `paid` until money
 * goes back, then `partly_refunded`, then `refunded`. Never `open`, `void` or
 * `uncollectible`: a checkout that did not settle is not money.
 */
const seatPaymentStatus =
  sql`case when ${fareCheckouts.refundedCents} <= 0 then 'paid' when ${fareCheckouts.refundedCents} >= ${checkoutChargedCents} then 'refunded' else 'partly_refunded' end`.mapWith(
    asOneOf(["paid", "partly_refunded", "refunded"]),
  );

/**
 * The ledger filter, read for seat payments. The same fields as
 * `shopOrderWhere` and the same meaning: the diver is the seat's, the
 * departure the checkout's, the date the day the money settled. A status no
 * settled payment can have (`open`, `void`, `uncollectible`) matches nothing.
 */
function seatPaymentWhere(shopId: string, filter: ShopOrderFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [
    eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
    eq(fareCheckouts.status, "completed"),
  ];
  if (filter.status) {
    if (filter.status === "paid") conditions.push(sql`${fareCheckouts.refundedCents} <= 0`);
    else if (filter.status === "partly_refunded" || filter.status === "refunded") {
      conditions.push(sql`${seatPaymentStatus} = ${filter.status}`);
    } else conditions.push(sql`false`);
  }
  if (filter.personId) conditions.push(eq(bookings.personId, filter.personId));
  if (filter.personQuery) conditions.push(personNameMatch(peopleWithRemoved, filter.personQuery));
  if (filter.q) {
    conditions.push(
      or(
        personNameMatch(peopleWithRemoved, filter.q),
        ilike(tripsWithDeleted.title, containsPattern(filter.q)),
      ),
    );
  }
  if (filter.tripId) conditions.push(eq(fareCheckouts.tripId, filter.tripId));
  if (filter.from) conditions.push(gte(fareCheckouts.completedAt, filter.from));
  if (filter.to) conditions.push(lt(fareCheckouts.completedAt, filter.to));
  return and(...conditions);
}

/**
 * The seat-payment branch of the ledger's union: the columns the order branch
 * selects, in the same order and under the same names (`pagedOrdersByDay`).
 */
export function seatLedgerEntries(db: DbExecutor, shopId: string, filter: ShopOrderFilter) {
  return db
    .select({
      kind: sql`'seat'`.mapWith(asOneOf(LEDGER_ENTRY_KINDS)).as("kind"),
      id: sql`${checkoutBookingsOfEitherPurpose.id}`.mapWith(asText).as("id"),
      at: sql`${fareCheckouts.completedAt}`.mapWith(asInstant).as("at"),
      personName: sql`${peopleWithRemoved.fullName}`.mapWith(asText).as("person_name"),
      currency: sql`${fareCheckouts.currency}`.mapWith(asText).as("currency"),
      netCents: seatNetCents.as("net_cents"),
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      fareCheckouts,
      and(
        eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId),
        eq(fareCheckouts.shopId, shopId),
      ),
    )
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(seatPaymentWhere(shopId, filter));
}

/** One seat a diver paid for online, as a ledger row and an export line read it. */
export type SeatPaymentRow = {
  /** The `booking_checkout_bookings` row: one seat on one checkout. */
  id: string;
  checkoutId: string;
  bookingId: string;
  paidAt: Date;
  currency: string;
  status: "paid" | "partly_refunded" | "refunded";
  /** This seat's share of what the checkout took. */
  amountCents: number;
  /** This seat's share of what went back. */
  refundedCents: number;
  /** This seat's allocated share of the checkout's tax. */
  taxCents: number;
  /** The whole checkout: one Stripe charge, for every seat it paid for. */
  checkout: { chargedCents: number; refundedCents: number; taxCents: number };
  person: { id: string; fullName: string };
  trip: { id: string; title: string; startsAt: Date };
};

const seatPaymentColumns = {
  id: checkoutBookingsOfEitherPurpose.id,
  checkoutId: fareCheckouts.id,
  bookingId: checkoutBookingsOfEitherPurpose.bookingId,
  paidAt: fareCheckouts.completedAt,
  currency: fareCheckouts.currency,
  status: seatPaymentStatus,
  amountCents: seatShare(checkoutChargedCents),
  refundedCents: seatShare(sql`${fareCheckouts.refundedCents}`),
  taxCents: checkoutBookingsOfEitherPurpose.taxCents,
  chargedCents: checkoutChargedCents,
  checkoutRefundedCents: fareCheckouts.refundedCents,
  checkoutTaxCents: fareCheckouts.taxCents,
  personId: peopleWithRemoved.id,
  personName: peopleWithRemoved.fullName,
  tripId: tripsWithDeleted.id,
  tripTitle: tripsWithDeleted.title,
  tripStartsAt: tripsWithDeleted.startsAt,
};

function seatPaymentQuery(db: DbExecutor, shopId: string) {
  return db
    .select(seatPaymentColumns)
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      fareCheckouts,
      and(
        eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId),
        eq(fareCheckouts.shopId, shopId),
      ),
    )
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .$dynamic();
}

function toSeatPaymentRow(row: {
  id: string;
  checkoutId: string;
  bookingId: string;
  paidAt: Date | null;
  currency: string;
  status: SeatPaymentRow["status"];
  amountCents: number;
  refundedCents: number;
  taxCents: number;
  chargedCents: number;
  checkoutRefundedCents: number;
  checkoutTaxCents: number | null;
  personId: string;
  personName: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
}): SeatPaymentRow {
  return {
    id: row.id,
    checkoutId: row.checkoutId,
    bookingId: row.bookingId,
    // A completed checkout always carries `completed_at`; the fallback is the
    // trip's own date only so the type holds, never a day a row reads under.
    paidAt: row.paidAt ?? row.tripStartsAt,
    currency: row.currency,
    status: row.status,
    amountCents: row.amountCents,
    refundedCents: row.refundedCents,
    taxCents: row.taxCents,
    checkout: {
      chargedCents: row.chargedCents,
      refundedCents: row.checkoutRefundedCents,
      taxCents: row.checkoutTaxCents ?? 0,
    },
    person: { id: row.personId, fullName: row.personName },
    trip: { id: row.tripId, title: row.tripTitle, startsAt: row.tripStartsAt },
  };
}

/** The ledger page's seat rows, by the ids the union put on it. One query whatever the count. */
export async function seatPaymentsByIds(
  db: DbExecutor,
  shopId: string,
  ids: readonly string[],
): Promise<Map<string, SeatPaymentRow>> {
  const rows = await seatPaymentQuery(db, shopId).where(
    and(
      eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
      eq(fareCheckouts.status, "completed"),
      inArray(checkoutBookingsOfEitherPurpose.id, [...ids]),
    ),
  );
  return new Map(rows.map((row) => [row.id, toSeatPaymentRow(row)]));
}

/** Every seat payment under the ledger's filter, for "Download orders (CSV)". */
export async function listSeatPaymentsForExport(
  db: DbExecutor,
  shopId: string,
  filter: ShopOrderFilter,
  limit: number,
): Promise<SeatPaymentRow[]> {
  const rows = await seatPaymentQuery(db, shopId)
    .where(seatPaymentWhere(shopId, filter))
    .orderBy(
      sql`${fareCheckouts.completedAt} desc`,
      sql`${fareCheckouts.id}`,
      sql`${peopleWithRemoved.fullName}`,
      sql`${checkoutBookingsOfEitherPurpose.id}`,
    )
    .limit(limit);
  return rows.map(toSeatPaymentRow);
}

/**
 * **Seats that sailed owing money with no order behind them**: a diver marked to pay at the shop
 * who boarded and never
 * did, or paid a deposit and never the rest. The Orders ledger cannot show
 * them, since nothing was invoiced, so the owed line counts them beside the
 * open orders.
 *
 * Only departures that have left: a seat on next Saturday's boat owing its
 * fare is the ordinary state of a pay-at-the-shop booking, money due at the
 * dock, not money to chase. An open order on the booking is already counted
 * among the orders, so the seat is not counted twice. A cancelled departure
 * or a cancelled seat owes nothing.
 */
export async function owedSeatsAfterSailing(
  db: DbExecutor,
  shopId: string,
  now: Date,
): Promise<{ count: number; cents: number }> {
  const rows = await db
    .select({
      participantType: bookings.participantType,
      trip: {
        priceCents: tripsWithDeleted.priceCents,
        snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
        riderPriceCents: tripsWithDeleted.riderPriceCents,
      },
      courseTitle: courses.title,
      coursePriceCents: courses.priceCents,
      courseELearningPriceCents: courses.eLearningPriceCents,
      paymentStatus: bookingPayments.status,
      paymentAmountCents: bookingPayments.amountCents,
      paidTowardFareCents,
    })
    .from(bookings)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(
        eq(tripsWithDeleted.id, bookings.tripId),
        eq(tripsWithDeleted.shopId, shopId),
        notRehearsal(tripsWithDeleted),
      ),
    )
    .leftJoin(courses, and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .leftJoin(
      orders,
      and(eq(orders.bookingId, bookings.id), eq(orders.shopId, shopId), eq(orders.status, "open")),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        seatHeld,
        ne(tripsWithDeleted.status, "cancelled"),
        lt(tripsWithDeleted.startsAt, now),
        isNull(orders.id),
        or(
          isNull(bookingPayments.status),
          inArray(bookingPayments.status, ["unpaid", "deposit_paid"]),
        ),
      ),
    );
  let cents = 0;
  let seats = 0;
  for (const row of rows) {
    const owed = seatBalanceOwedCentsFromJoinedRow(row);
    const depositOfUnknownSize = depositAmountUnrecorded({
      status: row.paymentStatus,
      amountCents: row.paymentAmountCents,
    });
    if (owed === null && !depositOfUnknownSize) continue;
    seats += 1;
    cents += owed ?? 0;
  }
  return { count: seats, cents };
}
