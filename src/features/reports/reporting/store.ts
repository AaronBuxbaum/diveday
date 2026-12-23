import {
  and,
  count,
  countDistinct,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { checkoutStillHoldsSeatMoney } from "@/db/money/checkout-shares";
import { tipNetCents } from "@/db/money/tip-amounts";
import { queryAll } from "@/db/platform/query-helpers";
import { fareCheckouts, tipCheckouts } from "@/db/schema";
import {
  boats,
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  courses,
  importedPaymentHistory,
  includingDeleted,
  orders,
  shops,
  tripLenses,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { buddyReferredSeatsForWindow } from "@/features/bookings/buddy-referrals";
import { emptyParticipantCounts } from "@/lib/bookings/participant-types";
import { seatListPriceCents } from "@/lib/money/deposits";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import type { MonthlyReportInput, ReportTrip } from "./rules";

/**
 * Bookings whose seat earned: the status that holds a seat, and no other. A
 * checked-in diver's seat is still `booked`; arrival is the trail's.
 *
 * **Not the roster set**, which is every non-cancelled booking and has included
 * a released `no_show` since the counter gained a writer for it —
 * a name the crew still account for over a seat the shop may already have sold
 * again. Kept as its own list rather than `seatHeld` on purpose: a
 * later change to what holds a seat against capacity should reach a revenue
 * metric as a decision, not as a side effect. `reporting.test.ts` pins the two
 * apart.
 */
export const ACTIVE_BOOKING_STATUSES = ["booked"] as const;
/**
 * Payment states that represent money actually collected (a deposit is partial,
 * but real).
 *
 * `partly_refunded` belongs here, and the reason is the whole of why this
 * constant is safe: what is summed is `amount_cents`, and that column holds
 * **what the shop still has**, not what it once charged. A partial refund
 * lowers it by exactly the amount that went back (`applyOrderUpdate`,
 * src/db/money/orders/), so revenue subtracts the refunded money by arithmetic
 * rather than by inferring it from a status word. Leaving the state out
 * instead would have taken the *retained* portion to zero as well — a shop
 * that handed back $30 of a $200 charge would have reported $0 for that seat.
 */
const COLLECTED_PAYMENT_STATUSES = ["paid", "deposit_paid", "partly_refunded"] as const;

/**
 * **The month's trip spine**: every trip `where` admits, with its capacity and
 * active-booking count. A left join keeps trips that sailed empty (count 0),
 * which still offered seats and belong in the fill-rate denominator.
 */
async function monthTripSpine(db: DbExecutor, shopId: string, where: SQL | undefined) {
  // The hull and the kind of day ride along: which boat
  // and which trip kind earned the money is the owner's monthly question, and
  // both are names on the departure's own row, re-scoped to the shop.
  return (
    db
      .select({
        tripId: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        startsAt: tripsWithDeleted.startsAt,
        capacity: tripsWithDeleted.capacity,
        activeBookings: count(bookings.id),
        boatName: boats.name,
        lensName: tripLenses.name,
        courseId: tripsWithDeleted.courseId,
      })
      .from(tripsWithDeleted)
      .leftJoin(
        bookings,
        and(
          eq(bookings.tripId, tripsWithDeleted.id),
          eq(bookings.shopId, shopId),
          inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
        ),
      )
      .leftJoin(boats, and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, shopId)))
      .leftJoin(
        tripLenses,
        and(eq(tripLenses.id, tripsWithDeleted.lensId), eq(tripLenses.shopId, shopId)),
      )
      // `notRehearsal()` here too, not only in the caller's window: a practice
      // run is never a month's departure, whoever asks for the spine.
      .where(and(where, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)))
      .groupBy(
        tripsWithDeleted.id,
        tripsWithDeleted.title,
        tripsWithDeleted.startsAt,
        tripsWithDeleted.capacity,
        boats.name,
        tripLenses.name,
        tripsWithDeleted.courseId,
      )
  );
}

type DepartureMoney = { gross: number; tax: number; passThrough: number };
type TaxAndFeeRow = { tripId: string; tax: unknown; passThrough: unknown };
type MoneyRow = { tripId: string; total: unknown; tax?: unknown; passThrough?: unknown };

/**
 * **Each departure's own net**: `getMonthlyReport`'s
 * booking-borne money reads, each grouped by departure, tallied per departure
 * and in total. The month is the departures' sum plus the money no departure
 * names (counter orders, imported history), so a ledger row's net and the
 * month's figure cannot disagree.
 */
function tallyByDeparture(reads: {
  baseRevenue: readonly MoneyRow[];
  checkoutTaxAndFees: readonly TaxAndFeeRow[];
  invoiceRevenue: readonly MoneyRow[];
  invoiceTaxAndFees: readonly TaxAndFeeRow[];
  /** The orders no booking names, summed: counter money on no departure. */
  counter: { total: unknown; tax: unknown; passThrough: unknown } | undefined;
}): { tripMoney: Map<string, DepartureMoney>; monthMoney: DepartureMoney; counterCents: number } {
  const tripMoney = new Map<string, DepartureMoney>();
  const add = (tripId: string, gross: unknown, tax: unknown, passThrough: unknown) => {
    const money = tripMoney.get(tripId) ?? { gross: 0, tax: 0, passThrough: 0 };
    money.gross += Number(gross ?? 0);
    money.tax += Number(tax ?? 0);
    money.passThrough += Number(passThrough ?? 0);
    tripMoney.set(tripId, money);
  };
  for (const row of reads.baseRevenue) add(row.tripId, row.total, 0, 0);
  for (const row of reads.checkoutTaxAndFees) add(row.tripId, 0, row.tax, row.passThrough);
  for (const row of reads.invoiceRevenue) add(row.tripId, row.total, row.tax, row.passThrough);
  for (const row of reads.invoiceTaxAndFees) add(row.tripId, 0, row.tax, row.passThrough);
  const counter = {
    gross: Number(reads.counter?.total ?? 0),
    tax: Number(reads.counter?.tax ?? 0),
    passThrough: Number(reads.counter?.passThrough ?? 0),
  };
  const monthMoney = { ...counter };
  for (const money of tripMoney.values()) {
    monthMoney.gross += money.gross;
    monthMoney.tax += money.tax;
    monthMoney.passThrough += money.passThrough;
  }
  // The counter's share, net on a departure's basis: the rows plus this plus
  // the imported slice are the month's figure, to the cent.
  const counterCents = counter.gross - counter.tax - counter.passThrough;
  return { tripMoney, monthMoney, counterCents };
}

/**
 * Seats a partner's link brought on this window's live departures, as a count
 * (`getMonthlyReport` says why never the slug). None while partner
 * links are off (the Features page); the seats keep their source and count again
 * once the switch is back on.
 */
async function partnerReferredSeatsForWindow(
  db: DbExecutor,
  shopId: string,
  inWindow: SQL | undefined,
) {
  const [totals] = await db
    .select({ seats: count(bookings.id) })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, and(eq(shops.id, bookings.shopId), eq(shops.partnerLinksEnabled, true)))
    .where(
      and(
        inWindow,
        isNull(tripsWithDeleted.deletedAt),
        eq(bookings.shopId, shopId),
        isNotNull(bookings.referralSource),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
      ),
    );
  return totals;
}

/**
 * Post-trip tips settled on this month's trips (PAY-M2). Anchored to the
 * trip's departure like every other figure here, not to when the diver
 * happened to tap the recap link, so a tip left the morning after a June
 * charter belongs to June's boat.
 *
 * Only `completed`: a pending Stripe session is money nobody has, and an
 * expired one is money nobody will get. Tips never reach the booking payment
 * gate — their own checkout purpose, their own Stripe session, 100% to the
 * shop (docs ADR 20260726-post-trip-tipping) — and every fare figure in `getMonthlyReport`
 * reads `fareCheckouts`, so this can never double-count against them; it
 * is returned as its own figure rather than added into them.
 *
 * Summed without a currency filter, exactly as `booking_payments` is in
 * `getMonthlyReport`. A checkout's `currency` is per-row and a shop can change currency
 * (docs ADR 20260731-shop-currency), so this report is single-currency by
 * assumption throughout — a pre-existing limitation of the whole page, not
 * one tips introduce.
 */
async function monthTipTotals(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  const [row] = await db
    .select({ total: sum(tipNetCents), tipCount: count(tipCheckouts.id) })
    .from(tipCheckouts)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tipCheckouts.tripId))
    .where(
      and(
        inWindow,
        eq(tipCheckouts.shopId, shopId),
        eq(tipCheckouts.status, "completed"),
        // A tip refunded in full is no tip this month.
        sql`${tipNetCents} > 0`,
      ),
    );
  return row;
}

// Waiver-complete bookings per trip. A waiver is signed once and then covers
// every one of that diver's bookings (20260721-waiver-sign-once), so an active
// booking counts as complete when its *person* holds a current completed,
// non-superseded release at the shop — matching the boarding gate, not merely a
// release issued for that exact booking. countDistinct on the booking id so a
// diver with several signed releases still counts their booking once.
async function monthlyWaiverRows(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  return db
    .select({
      tripId: tripsWithDeleted.id,
      waiverComplete: countDistinct(bookings.id),
    })
    .from(tripsWithDeleted)
    .innerJoin(
      bookings,
      and(
        eq(bookings.tripId, tripsWithDeleted.id),
        eq(bookings.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
      ),
    )
    .innerJoin(
      waiverRecords,
      and(
        eq(waiverRecords.personId, bookings.personId),
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.status, "completed"),
        isNull(waiverRecords.supersededAt),
      ),
    )
    .where(and(inWindow, isNull(tripsWithDeleted.deletedAt)))
    .groupBy(tripsWithDeleted.id);
}

// Money collected on this month's trips. The base is each booking's current
// payment row, which correctly covers full payments, deposits not yet topped
// up, full refunds (excluded — the row leaves `COLLECTED_PAYMENT_STATUSES`),
// partial refunds (counted at what is left, because `amount_cents` is the
// retained figure), and staff manual marks.
// `bookings`/`bookingPayments` carry their own (independently-writable)
// `shop_id` alongside the FK chain to `trips` — every join here is scoped
// to both, so this never trusts a child row's own shop_id alone (CR-007).
async function monthlyBaseRevenue(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  return db
    .select({ tripId: tripsWithDeleted.id, total: sum(bookingPayments.amountCents) })
    .from(bookingPayments)
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingPayments.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        inWindow,
        eq(bookingPayments.shopId, shopId),
        inArray(bookingPayments.status, [...COLLECTED_PAYMENT_STATUSES]),
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

const seatHoldsMoney = (shopId: string) =>
  and(
    eq(bookingPayments.bookingId, bookings.id),
    eq(bookingPayments.shopId, shopId),
    inArray(bookingPayments.status, [...COLLECTED_PAYMENT_STATUSES]),
  );

const paidEntry = alias(bookingPaymentEvents, "paid_entry");
const freshStart = alias(bookingPaymentEvents, "fresh_start");

const paidSinceSeatWasRefunded = (db: DbExecutor, paymentRef: AnyPgColumn) =>
  exists(
    db
      .select({ id: paidEntry.id })
      .from(paidEntry)
      .where(
        and(
          eq(paidEntry.shopId, bookings.shopId),
          eq(paidEntry.bookingId, bookings.id),
          eq(paidEntry.providerRef, paymentRef),
          inArray(paidEntry.status, [...COLLECTED_PAYMENT_STATUSES]),
          notExists(
            db
              .select({ id: freshStart.id })
              .from(freshStart)
              .where(
                and(
                  eq(freshStart.shopId, paidEntry.shopId),
                  eq(freshStart.bookingId, paidEntry.bookingId),
                  eq(freshStart.previousStatus, "refunded"),
                  ne(freshStart.status, "refunded"),
                  ne(freshStart.operation, "refund_failed"),
                  sql`(${freshStart.occurredAt}, ${freshStart.seq}) > (${paidEntry.occurredAt}, ${paidEntry.seq})`,
                ),
              ),
          ),
        ),
      ),
  );

async function monthlyCheckoutTaxAndFees(
  db: DbExecutor,
  shopId: string,
  inWindow: SQL | undefined,
) {
  return db
    .select({
      tripId: tripsWithDeleted.id,
      tax: sum(checkoutBookingsOfEitherPurpose.taxCents),
      passThrough: sum(checkoutBookingsOfEitherPurpose.passThroughCents),
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      fareCheckouts,
      and(
        eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId),
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.status, "completed"),
      ),
    )
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(bookingPayments, seatHoldsMoney(shopId))
    .where(
      and(
        inWindow,
        paidSinceSeatWasRefunded(db, fareCheckouts.stripeSessionId),
        checkoutStillHoldsSeatMoney,
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

async function monthlyInvoiceTaxAndFees(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  return db
    .select({
      tripId: tripsWithDeleted.id,
      tax: sum(orders.taxCents),
      passThrough: sum(orders.passThroughCents),
    })
    .from(orders)
    .innerJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(bookingPayments, seatHoldsMoney(shopId))
    .where(
      and(
        inWindow,
        eq(orders.shopId, shopId),
        inArray(orders.status, ["paid", "partly_refunded"]),
        paidSinceSeatWasRefunded(db, orders.stripeInvoiceId),
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

/**
 * **The same seats, by what each person did aboard** (ADR
 * 20261007-participant-types). Same basis as `seatsBooked` — active bookings
 * on this month's live trips — so the split always sums to it.
 */
async function monthlySeatsByType(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  const rows = await db
    .select({ participantType: bookings.participantType, seats: count(bookings.id) })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        inWindow,
        isNull(tripsWithDeleted.deletedAt),
        eq(bookings.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
      ),
    )
    .groupBy(bookings.participantType);
  const seatsByType = emptyParticipantCounts();
  for (const row of rows) seatsByType[row.participantType] += Number(row.seats);
  return seatsByType;
}

/**
 * **What the month's seats were billed at** — the "Billed" figure: each active
 * seat's list price on its departure (a course seat is the course's), less the
 * percent off its completed checkout carried, before any deposit or refund. A
 * fixed-amount code is not taken off: the seat does not record its share.
 */
async function monthlyBilledCents(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  // The biggest percent off any completed checkout gave this seat.
  const percentOff = sql<number | null>`(
    select max(${fareCheckouts.appliedDiscountPercent})
    from ${checkoutBookingsOfEitherPurpose}
    join ${fareCheckouts} on ${fareCheckouts.id} = ${checkoutBookingsOfEitherPurpose.checkoutId}
    where ${checkoutBookingsOfEitherPurpose.bookingId} = ${bookings.id}
      and ${fareCheckouts.status} = 'completed'
  )`.mapWith(Number);
  const rows = await db
    .select({
      participantType: bookings.participantType,
      priceCents: tripsWithDeleted.priceCents,
      snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
      riderPriceCents: tripsWithDeleted.riderPriceCents,
      courseTitle: courses.title,
      coursePriceCents: courses.priceCents,
      courseELearningPriceCents: courses.eLearningPriceCents,
      seats: count(bookings.id),
      percentOff,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .where(
      and(
        inWindow,
        isNull(tripsWithDeleted.deletedAt),
        eq(bookings.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
      ),
    )
    .groupBy(
      bookings.participantType,
      tripsWithDeleted.priceCents,
      tripsWithDeleted.snorkelerPriceCents,
      tripsWithDeleted.riderPriceCents,
      courses.title,
      courses.priceCents,
      courses.eLearningPriceCents,
      percentOff,
    );
  return rows.reduce(
    (sum, row) =>
      sum +
      Number(row.seats) *
        (1 - (row.percentOff ?? 0) / 100) *
        (seatListPriceCents(
          row,
          row.courseTitle === null
            ? null
            : {
                title: row.courseTitle,
                priceCents: row.coursePriceCents,
                eLearningPriceCents: row.courseELearningPriceCents,
              },
          row.participantType,
        ) ?? 0),
    0,
  );
}

/**
 * The month's numbers, anchored to trips that *departed* in `[startUtc, endUtc)`.
 * Returns the raw per-trip rows and the revenue total; all the derived rates
 * live in the pure `summarizeMonth` (src/features/reports/reporting/rules.ts) so this file stays a
 * thin, timezone-agnostic query — the caller converts the shop-local month into
 * the UTC window with src/lib/time/zoned.ts.
 *
 * A cancelled trip keeps its departure time, capacity, and bookings (only its
 * `status` flips), so every aggregate here filters it out — the page reports on
 * trips that *sailed*, and a cancelled boat sailed nothing.
 *
 * Separate queries rather than one wide join: mixing a bookings count and a
 * waiver-completed count in a single grouped select double-counts across the
 * join fan-out, and revenue lives on different tables entirely.
 */
export async function getMonthlyReport(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  options: { currency?: string; timeZone?: string } = {},
): Promise<MonthlyReportInput> {
  // **The rule for deleted departures, and why the money joins skip it**
  //. The trip spine, the waiver count and the referral count
  // carry the `trips` view; the booking-borne money queries join on this alone.
  // That is not a gap, and adding the `trips` view to them would filter against a
  // state the product cannot produce: every one of them reaches `trips`
  // *through* `bookings`, and `deleteTrip` (src/db/trips/trips-schedule.ts) refuses
  // with `has_roster` any departure that has ever held a booking, cancelled
  // ones included, under a row lock. So a deleted departure has no payment, no
  // checkout, no invoice and no tip, and the month's revenue and its seats
  // always read the same boats. `reporting.test.ts` pins the refusal rather
  // than a zero sum, because the refusal is what keeps this true.
  //
  // Two routes reach a deleted departure with bookings: the e2e-only `offSeason` fact
  // (demo shops only; revenue against no seats after it is that seed, not this report), and a
  // rehearsal cleared overnight, which `inWindow` leaves out as it does every rehearsal.
  const inWindow = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    notRehearsal(tripsWithDeleted),
    gte(tripsWithDeleted.startsAt, startUtc),
    lt(tripsWithDeleted.startsAt, endUtc),
  );

  const readTripRows = async () => monthTripSpine(db, shopId, inWindow);

  // Older/demo data can contain a paid invoice without the booking-payment
  // mirror (the invoice is still the authoritative collected amount). Use it
  // only when no current payment row exists, avoiding double counting the
  // normal webhook/manual-payment path above.
  const readInvoiceRevenue = async () =>
    db
      .select({
        tripId: tripsWithDeleted.id,
        total: sum(orders.amountPaidCents),
        tax: sum(orders.taxCents),
        passThrough: sum(orders.passThroughCents),
      })
      .from(orders)
      .innerJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          inWindow,
          eq(orders.shopId, shopId),
          // `partly_refunded` as well as `paid`: `amount_paid_cents` is what the
          // shop still holds, so the row's own figure is already net of what
          // went back, and dropping the status entirely would report a
          // part-refunded invoice as no revenue at all rather than as less of
          // it.
          inArray(orders.status, ["paid", "partly_refunded"]),
          gt(orders.amountPaidCents, 0),
          not(
            exists(
              db
                .select({ id: bookingPayments.id })
                .from(bookingPayments)
                .where(
                  and(
                    eq(bookingPayments.bookingId, orders.bookingId),
                    eq(bookingPayments.shopId, shopId),
                  ),
                ),
            ),
          ),
        ),
      )
      .groupBy(tripsWithDeleted.id);

  // **Orders that belong to no booking**: a gear rental at the counter, a
  // retail sale, an air fill. No departure names them, so they are anchored to
  // when the money arrived (`paid_at`) inside the same window, and counted on
  // the same retained basis as the invoices above (`amount_paid_cents`, net of
  // refunds; a void counter order is zeroed). This is where a payment taken at
  // the counter in cash or on the shop's own card machine reaches Reports (ADR
  // 20261009-counter-payments); a Stripe-invoiced one with no booking was
  // missing from the month for the same reason and arrives here too.
  const readStandaloneOrderRevenue = async () =>
    db
      .select({
        total: sql<string>`sum(${orders.amountPaidCents} - ${orders.tipCents})`,
        tax: sum(orders.taxCents),
        passThrough: sum(orders.passThroughCents),
      })
      .from(orders)
      .where(
        and(
          eq(orders.shopId, shopId),
          isNull(orders.bookingId),
          inArray(orders.status, ["paid", "partly_refunded"]),
          gt(orders.amountPaidCents, 0),
          gte(orders.paidAt, startUtc),
          lt(orders.paidAt, endUtc),
        ),
      );

  // Imported source history is not tied to a local trip, so it lives on its
  // own calendar-day timeline rather than pretending an imported booking was a
  // DiveDay departure. It can affect the aggregate only if the import parser
  // named a currency and that currency matches this shop's declared one; other
  // rows remain visible in Orders but are structurally incapable of entering a
  // single-currency report. `direction` is a conservative source classifier,
  // never an order or booking-payment status.
  const importStart = calendarDateInTimezone(startUtc, options.timeZone ?? "UTC");
  const importEnd = calendarDateInTimezone(endUtc, options.timeZone ?? "UTC");
  const readImportedFinancialTotals = async () =>
    db
      .select({
        payments: sql<string>`coalesce(sum(case when ${importedPaymentHistory.direction} = 'payment' then ${importedPaymentHistory.amountCents} else 0 end), 0)`,
        refunds: sql<string>`coalesce(sum(case when ${importedPaymentHistory.direction} = 'refund' then ${importedPaymentHistory.amountCents} else 0 end), 0)`,
        count: count(importedPaymentHistory.id),
      })
      .from(importedPaymentHistory)
      .where(
        and(
          eq(importedPaymentHistory.shopId, shopId),
          eq(importedPaymentHistory.currency, options.currency ?? "usd"),
          isNotNull(importedPaymentHistory.amountCents),
          inArray(importedPaymentHistory.direction, ["payment", "refund"]),
          gte(importedPaymentHistory.occurredOn, importStart),
          lt(importedPaymentHistory.occurredOn, importEnd),
        ),
      );

  const readTipTotals = async () => monthTipTotals(db, shopId, inWindow);

  // **How many seats arrived on a partner link this month** — a count, and
  // deliberately not a list of who.
  //
  // Counted on the same basis as `seatsBooked` — active bookings on this
  // month's live trips — so a shop reading "34 seats" above and "6 arrived on
  // a partner link" here is reading two slices of one number rather than two
  // numbers that happen to sit on one page. The referral is on the seat, so a
  // party of four booked through a hotel's link counts four.
  //
  // **The slug never leaves this function**: unrecognised partner links show
  // as a count, never the stranger's text. `partnerLinkUrl` is stateless — it turns a name a
  // manager typed into a URL and writes no row — so there is no list of
  // partners a shop generated, and nothing anywhere can tell a hotel's slug
  // from one an anonymous visitor invented by hand-editing the storefront URL
  // and booking a seat. Until a stored partner list exists (deferred with the
  // rest of the adjacent-business work), *every* value in this column is
  // attacker-influenceable text, and a monthly report that prints it presents
  // `call-555-0100-for-cheaper-dives` to an owner as a business fact.
  //
  // A count carries none of that payload and still tells the shop the thing
  // they would otherwise lose: that their partner links are working, and how
  // hard. The raw slug stays on the booking — the arrival is real, and a
  // partner list arriving later can name these seats retroactively.
  //
  // This replaced a `group by referral_source ... limit 10`. The cap bounded
  // how many rows could appear; it reserved none of them for a partner the
  // shop knew, so a quiet month with two genuine partners at one booking each
  // was fully displaced by an attacker with two bookings per invented slug.
  const readReferredTotals = async () => partnerReferredSeatsForWindow(db, shopId, inWindow);

  // **The row lever W adds to the month**: seats a diver's own link brought. Counted on this window's live
  // departures, the basis every other figure on this page uses, and kept apart
  // from `partnerReferredSeats` above — a hotel and a friend are not the same
  // fact.
  const readBuddyReferredSeats = async () =>
    buddyReferredSeatsForWindow(db, shopId, startUtc, endUtc);

  // Four independent reads per pool wave; queryAll serializes each wave
  // on a pinned transaction. No aggregate depends on another aggregate.
  const [tripRows, waiverRows, baseRevenue] = await queryAll(db, [
    readTripRows,
    () => monthlyWaiverRows(db, shopId, inWindow),
    () => monthlyBaseRevenue(db, shopId, inWindow),
  ]);
  const [checkoutTaxAndFees, invoiceRevenue, invoiceTaxAndFees] = await queryAll(db, [
    () => monthlyCheckoutTaxAndFees(db, shopId, inWindow),
    readInvoiceRevenue,
    () => monthlyInvoiceTaxAndFees(db, shopId, inWindow),
  ]);
  const [[standaloneOrderRevenue], [importedFinancialTotals], tipTotals, referredTotals] =
    await queryAll(db, [
      readStandaloneOrderRevenue,
      readImportedFinancialTotals,
      readTipTotals,
      readReferredTotals,
    ]);
  const [buddyReferredSeats, seatsByType, billedCents] = await queryAll(db, [
    readBuddyReferredSeats,
    () => monthlySeatsByType(db, shopId, inWindow),
    () => monthlyBilledCents(db, shopId, inWindow),
  ]);

  const waiverByTrip = new Map(waiverRows.map((row) => [row.tripId, Number(row.waiverComplete)]));

  // **Each departure's own net**: the booking-borne reads
  // above by departure, so a row's net and the month are one sum (`tallyByDeparture`).
  const { tripMoney, monthMoney, counterCents } = tallyByDeparture({
    baseRevenue,
    checkoutTaxAndFees,
    invoiceRevenue,
    invoiceTaxAndFees,
    counter: standaloneOrderRevenue,
  });

  const reportTrips: ReportTrip[] = tripRows.map((row) => {
    const money = tripMoney.get(row.tripId);
    return {
      tripId: row.tripId,
      title: row.title,
      startsAt: row.startsAt,
      capacity: row.capacity,
      activeBookings: Number(row.activeBookings),
      waiverComplete: waiverByTrip.get(row.tripId) ?? 0,
      netCents: money ? money.gross - money.tax - money.passThrough : 0,
      boatName: row.boatName ?? null,
      kindName: row.lensName ?? null,
      isCourse: row.courseId !== null,
    };
  });

  const { gross: currentRevenueCents, tax: taxCents, passThrough: passThroughCents } = monthMoney;
  const importedPaymentCents = Number(importedFinancialTotals?.payments ?? 0);
  const importedRefundCents = Number(importedFinancialTotals?.refunds ?? 0);

  return {
    trips: reportTrips,
    revenueCents:
      currentRevenueCents -
      taxCents -
      passThroughCents +
      importedPaymentCents -
      importedRefundCents,
    passThroughCents,
    taxCents,
    counterCents,
    billedCents,
    collectedCents: monthMoney.gross - monthMoney.tax - monthMoney.passThrough - counterCents,
    importedPaymentCents,
    importedRefundCents,
    importedFinancialRecordCount: Number(importedFinancialTotals?.count ?? 0),
    tipsCents: Number(tipTotals?.total ?? 0),
    tipCount: Number(tipTotals?.tipCount ?? 0),
    partnerReferredSeats: Number(referredTotals?.seats ?? 0),
    buddyReferredSeats,
    seatsByType,
  };
}
