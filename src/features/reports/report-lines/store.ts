import {
  and,
  countDistinct,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { packageOrderStillBacks } from "@/db/money/dive-packages";
import { queryAll } from "@/db/platform/query-helpers";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import { fareCheckouts } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  divePackageEntitlements,
  divePackages,
  importedPaymentHistory,
  includingDeleted,
  includingRehearsals,
  orderLineItems,
  orders,
  paymentDisputes,
  tripsWithDeleted,
  workOrderBills,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { type BuddyReferrer, buddyReferrersForWindow } from "@/features/bookings/buddy-referrals";
import { listShopPayoutsArriving, type ShopPayout } from "@/features/money/payouts";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import {
  checkoutKeptRatio,
  counterReceiptRevenueParts,
  orderKeptRatio,
  packageDiveValueCents,
  type RevenueLine,
  type RevenueLinePart,
  revenueByLine,
  revenueLineForOrderItem,
} from "./rules";

/**
 * The three facts the Reports page adds under the month's headline figures:
 * the money by line, what the shop still owes in
 * unused package dives, and how many of the month's divers had been out with
 * the shop before. The rules live in `src/features/reports/report-lines/rules.ts`; this reads the
 * rows behind them.
 */
export type MonthMoneyDetail = {
  /** Paid in the calendar month, net of tax, pass-through and refunds; zero lines left out. */
  lines: Array<{ line: RevenueLine; cents: number }>;
  /** Unused, unexpired package dives at the end of the window (or now, for the current month). */
  packageDivesOwed: { dives: number; valueCents: number };
  /** Distinct divers on this month's departures, and how many had dived with the shop before. */
  divers: { total: number; returning: number };
  /**
   * What left the month's money, on the same
   * paid-in-the-month basis as `lines`: refunds of money paid this month, what
   * discount codes took off this month's checkouts, and Stripe's fees on the
   * payouts that reached the bank this month — null when no payout this month
   * says what its fees were, which is not the same as none.
   */
  out: {
    refundedCents: number;
    discountedCents: number;
    stripeFeesCents: number | null;
    /** Card disputes lost this month: their reversal lines, by the day each was lost. */
    disputesLostCents: number;
  };
  /** Stripe payouts arriving at the bank this month, oldest first (ADR 20261012-payouts-reach-diveday). */
  payouts: ShopPayout[];
  /** The divers whose buddy links brought this month's buddy seats, most friends first. */
  buddyReferrers: BuddyReferrer[];
  /**
   * **Money taken at the counter this month, tax included**:
   * cash, the shop's own card machine or a room charge, paid in the month.
   * DiveDay holds no tax rate for a shop, so `recordCounterOrder` and
   * `recordPaymentOnOpenOrder` write `tax_cents = 0` and the whole figure is
   * counted; Reports says so beside its tax figure while this is above zero.
   * An order whose tax Stripe computed before it was settled at the counter
   * carries its tax and is not counted here.
   */
  counterTaxIncludedCents: number;
};

const ACTIVE_BOOKING_STATUSES = ["booked"] as const;
/** An order the shop still holds money on; a fully refunded one holds none. */
const KEPT_ORDER_STATUSES = ["paid", "partly_refunded"] as const;

/** Money a staff member marked by hand: what the booking holds now, not a refunded or waived one. */
const MARKED_PAYMENT_STATUSES = ["paid", "deposit_paid", "partly_refunded"] as const;

/** A month's UTC calendar bounds, or the given window when no month is named. */
function payoutWindow(
  month: { year: number; month: number } | undefined,
  from: Date,
  to: Date,
): { from: Date; to: Date } {
  if (!month) return { from, to };
  return {
    from: new Date(Date.UTC(month.year, month.month - 1, 1)),
    to: new Date(Date.UTC(month.year, month.month, 1)),
  };
}

export async function getMonthMoneyDetail(
  db: DbExecutor,
  {
    shopId,
    startUtc,
    endUtc,
    now,
    shopMoney,
    payoutMonth,
  }: {
    shopId: string;
    startUtc: Date;
    endUtc: Date;
    now: Date;
    /** The shop's currency and zone: imported history is counted in that currency, by its own calendar day. */
    shopMoney: { currency: string; timeZone: string };
    /**
     * The calendar month a payout's arrival day is read against. Stripe states
     * that day at UTC midnight, so payouts are read over the month's UTC
     * calendar bounds rather than the shop's: a shop's month starts hours after
     * a payout that arrives on its first day. Absent, the month's own bounds.
     */
    payoutMonth?: { year: number; month: number };
  },
): Promise<MonthMoneyDetail> {
  const [lines, packageDivesOwed, divers, out, payouts, buddyReferrers, counter] = await queryAll(
    db,
    [
      () => moneyByLine(db, shopId, startUtc, endUtc, shopMoney),
      () => packageDivesOwedAt(db, shopId, endUtc < now ? endUtc : now),
      () => returningDivers(db, shopId, startUtc, endUtc),
      () => moneyOut(db, shopId, startUtc, endUtc),
      () => listShopPayoutsArriving(db, shopId, payoutWindow(payoutMonth, startUtc, endUtc)),
      () => buddyReferrersForWindow(db, shopId, startUtc, endUtc),
      () => counterTaxIncluded(db, shopId, startUtc, endUtc),
    ],
  );
  const paidFees = payouts.flatMap((payout) =>
    payout.status === "paid" && payout.feeCents !== null ? [payout.feeCents] : [],
  );
  return {
    lines,
    packageDivesOwed,
    divers,
    out: {
      ...out,
      stripeFeesCents: paidFees.length > 0 ? paidFees.reduce((sum, fee) => sum + fee, 0) : null,
    },
    payouts,
    buddyReferrers,
    counterTaxIncludedCents: counter,
  };
}

/** What the counter took in the window with no tax split out of it; see `counterTaxIncludedCents`. */
export async function counterTaxIncluded(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql`coalesce(sum(${orders.amountPaidCents}), 0)`.mapWith(asInteger) })
    .from(includingRehearsals(orders, "a rehearsal seat is never invoiced"))
    .where(
      and(
        eq(orders.shopId, shopId),
        ne(orders.collection, "stripe_invoice"),
        inArray(orders.status, [...KEPT_ORDER_STATUSES]),
        eq(orders.taxCents, 0),
        sql`coalesce((${orders.counterReceipt}->>'taxKnown')::boolean, false) = false`,
        gt(orders.amountPaidCents, 0),
        gte(orders.paidAt, startUtc),
        lt(orders.paidAt, endUtc),
      ),
    );
  return row?.total ?? 0;
}

/**
 * Refunds and discounts on the money paid in the window. Every figure is a
 * stored row's own: `refunded_cents` is what Stripe reported reversing (or
 * DiveDay refunded), and a checkout's discount is the snapshot taken when the
 * code was handed to Stripe (`applied_discount_cents`, or the percent of the
 * asked total), never re-derived from a code as it reads today.
 */
async function moneyOut(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
): Promise<{ refundedCents: number; discountedCents: number; disputesLostCents: number }> {
  const [orderRefunds] = await db
    .select({ total: sql`coalesce(sum(${orders.refundedCents}), 0)`.mapWith(asInteger) })
    .from(includingRehearsals(orders, "a rehearsal seat is never invoiced"))
    .where(and(eq(orders.shopId, shopId), gte(orders.paidAt, startUtc), lt(orders.paidAt, endUtc)));
  const [checkoutMoney] = await db
    .select({
      refunded: sql`coalesce(sum(${fareCheckouts.refundedCents}), 0)`.mapWith(asInteger),
      discounted: sql`coalesce(sum(${fareCheckouts.discountOffCents}), 0)`.mapWith(asInteger),
    })
    .from(includingRehearsals(fareCheckouts, "a rehearsal is never checked out"))
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.status, "completed"),
        gte(fareCheckouts.completedAt, startUtc),
        lt(fareCheckouts.completedAt, endUtc),
      ),
    );
  const [lostDisputes] = await db
    .select({ total: sql`coalesce(sum(${paymentDisputes.amountCents}), 0)`.mapWith(asInteger) })
    .from(paymentDisputes)
    .where(
      and(
        eq(paymentDisputes.shopId, shopId),
        gte(paymentDisputes.reversedAt, startUtc),
        lt(paymentDisputes.reversedAt, endUtc),
      ),
    );
  return {
    refundedCents: (orderRefunds?.total ?? 0) + (checkoutMoney?.refunded ?? 0),
    discountedCents: checkoutMoney?.discounted ?? 0,
    disputesLostCents: lostDisputes?.total ?? 0,
  };
}

async function moneyByLine(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  shopMoney: { currency: string; timeZone: string },
): Promise<Array<{ line: RevenueLine; cents: number }>> {
  return revenueByLine(await moneyParts(db, shopId, startUtc, endUtc, shopMoney));
}

// Every line of every invoice paid in the window. Whether the invoice bills
// a gear-bench job, and whether its booking's departure is a course session,
// decide the line; each line's kept share is the order's own.
function paidOrderLines(db: DbExecutor, shopId: string, startUtc: Date, endUtc: Date) {
  return includingRehearsals(
    db
      .select({
        orderId: orders.id,
        counterReceipt: orders.counterReceipt,
        taxCents: orders.taxCents,
        taxInclusive: orders.taxInclusive,
        tipCents: orders.tipCents,
        passThroughCents: orders.passThroughCents,
        kind: orderLineItems.kind,
        quantity: orderLineItems.quantity,
        unitAmountCents: orderLineItems.unitAmountCents,
        amountPaidCents: orders.amountPaidCents,
        totalCents: orders.totalCents,
        workOrder:
          sql`exists (select 1 from ${workOrderBills} where ${workOrderBills.orderId} = ${orders.id} and ${workOrderBills.shopId} = ${shopId})`.mapWith(
            asBoolean,
          ),
        courseTrip: sql`${tripsWithDeleted.courseId} is not null`.mapWith(asBoolean),
      })
      .from(orderLineItems)
      .innerJoin(orders, and(eq(orders.id, orderLineItems.orderId), eq(orders.shopId, shopId)))
      .leftJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
      .leftJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
      )
      .where(
        and(
          eq(orderLineItems.shopId, shopId),
          inArray(orders.status, [...KEPT_ORDER_STATUSES]),
          gte(orders.paidAt, startUtc),
          lt(orders.paidAt, endUtc),
        ),
      ),
    "a rehearsal seat is never invoiced",
  );
}

// Every seat of every booking checkout completed in the window: its trip
// ask goes to Courses or Fun dives by its departure, its gear to Rentals,
// and its pass-through nowhere.
function completedCheckoutSeats(db: DbExecutor, shopId: string, startUtc: Date, endUtc: Date) {
  return includingRehearsals(
    db
      .select({
        tripCents:
          sql`coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents})`.mapWith(
            asInteger,
          ),
        gearCents: checkoutBookingsOfEitherPurpose.gearCents,
        totalCents: fareCheckouts.totalCents,
        settledTotalCents: fareCheckouts.settledTotalCents,
        taxCents: fareCheckouts.taxCents,
        refundedCents: fareCheckouts.refundedCents,
        courseTrip: sql`${tripsWithDeleted.courseId} is not null`.mapWith(asBoolean),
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
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
      )
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
          eq(fareCheckouts.status, "completed"),
          gte(fareCheckouts.completedAt, startUtc),
          lt(fareCheckouts.completedAt, endUtc),
        ),
      ),
    "a rehearsal is never checked out",
  );
}

// Every booking a staff member marked paid by hand (cash at the desk, a
// transfer), on its departure's line, by the day the mark was last set
//. Only rows no provider wrote: a Stripe-settled seat is
// counted through its checkout or invoice above, and a prepaid package dive
// was money on the day the package sold. `amount_cents` is what the booking
// still holds, so a part refund is already off it.
function handMarkedSeats(db: DbExecutor, shopId: string, startUtc: Date, endUtc: Date) {
  return db
    .select({
      amountCents:
        sql`case when ${bookingPayments.provider} = 'mixed' then ${bookingPayments.manualHeldCents} else ${bookingPayments.amountCents} end`.mapWith(
          asInteger,
        ),
      courseTrip: sql`${tripsWithDeleted.courseId} is not null`.mapWith(asBoolean),
    })
    .from(bookingPayments)
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingPayments.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(
        eq(tripsWithDeleted.id, bookings.tripId),
        eq(tripsWithDeleted.shopId, shopId),
        notRehearsal(tripsWithDeleted),
      ),
    )
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        or(isNull(bookingPayments.provider), eq(bookingPayments.provider, "mixed")),
        inArray(bookingPayments.status, [...MARKED_PAYMENT_STATUSES]),
        isNotNull(bookingPayments.amountCents),
        gte(bookingPayments.updatedAt, startUtc),
        lt(bookingPayments.updatedAt, endUtc),
      ),
    );
}

// History carried from the shop's previous system, net of its refunds, on
// the rule the month's Revenue already counts it by (`getMonthlyReport`):
// only amounts the import could read in the shop's own currency, on the
// shop's own calendar days. It names no line of its own, so it is one.
function importedNetRows(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  shopMoney: { currency: string; timeZone: string },
) {
  return db
    .select({
      cents:
        sql`coalesce(sum(case when ${importedPaymentHistory.direction} = 'payment' then ${importedPaymentHistory.amountCents} else -${importedPaymentHistory.amountCents} end), 0)`.mapWith(
          asInteger,
        ),
    })
    .from(importedPaymentHistory)
    .where(
      and(
        eq(importedPaymentHistory.shopId, shopId),
        eq(importedPaymentHistory.currency, shopMoney.currency),
        isNotNull(importedPaymentHistory.amountCents),
        inArray(importedPaymentHistory.direction, ["payment", "refund"]),
        gte(
          importedPaymentHistory.occurredOn,
          calendarDateInTimezone(startUtc, shopMoney.timeZone),
        ),
        lt(importedPaymentHistory.occurredOn, calendarDateInTimezone(endUtc, shopMoney.timeZone)),
      ),
    );
}

/** Every receipt paid in the window, as parts for the Reports money lines. */
async function moneyParts(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  shopMoney: { currency: string; timeZone: string },
): Promise<RevenueLinePart[]> {
  const orderLines = await paidOrderLines(db, shopId, startUtc, endUtc);
  const checkoutSeats = await completedCheckoutSeats(db, shopId, startUtc, endUtc);
  const markedSeats = await handMarkedSeats(db, shopId, startUtc, endUtc);
  const [importedNet] = await importedNetRows(db, shopId, startUtc, endUtc, shopMoney);

  const parts: RevenueLinePart[] = [];
  const counterGroups = new Map<string, typeof orderLines>();
  for (const row of orderLines) {
    if (row.counterReceipt) {
      const group = counterGroups.get(row.orderId) ?? [];
      group.push(row);
      counterGroups.set(row.orderId, group);
      continue;
    }
    const line = revenueLineForOrderItem(row.kind, {
      workOrder: row.workOrder,
      courseTrip: row.courseTrip,
    });
    if (!line) continue;
    parts.push({
      line,
      cents: row.quantity * row.unitAmountCents,
      keptRatio: orderKeptRatio(row),
    });
  }
  for (const group of counterGroups.values()) {
    const receipt = group[0];
    if (!receipt) continue;
    parts.push(
      ...counterReceiptRevenueParts(
        group.map((row) => ({
          ...row,
          kind: row.kind,
          workOrder: row.workOrder,
          courseTrip: row.courseTrip,
        })),
        Math.max(
          0,
          receipt.amountPaidCents - receipt.taxCents - receipt.tipCents - receipt.passThroughCents,
        ),
      ),
    );
  }
  for (const row of checkoutSeats) {
    const keptRatio = checkoutKeptRatio(row);
    parts.push({
      line: row.courseTrip ? "courses" : "funDives",
      cents: row.tripCents,
      keptRatio,
    });
    parts.push({ line: "rentals", cents: row.gearCents, keptRatio });
  }
  for (const row of markedSeats) {
    parts.push({
      line: row.courseTrip ? "courses" : "funDives",
      cents: row.amountCents ?? 0,
      keptRatio: 1,
    });
  }
  parts.push({ line: "imported", cents: importedNet?.cents ?? 0, keptRatio: 1 });
  return parts;
}

/**
 * Package dives sold and not yet taken at `asOf`, and what they are worth at
 * the price each was bought for.
 *
 * Read back in time rather than off the current state, so last March's report
 * says what was owed at the end of last March: a dive granted by then, not
 * spent by then (`consumed_at` empty or later), and not lapsed by then. Only
 * on an order the shop still holds money for — a refunded package is owed
 * nothing.
 *
 * Also the "Dives owed on packages" line under Dive packages, at now.
 */
export async function packageDivesOwedAt(
  db: DbExecutor,
  shopId: string,
  asOf: Date,
): Promise<{ dives: number; valueCents: number }> {
  const rows = await includingRehearsals(
    db
      .select({
        dives: countDistinct(divePackageEntitlements.id),
        unitAmountCents: orderLineItems.unitAmountCents,
        diveCount: divePackages.diveCount,
      })
      .from(divePackageEntitlements)
      .innerJoin(
        orders,
        and(eq(orders.id, divePackageEntitlements.orderId), eq(orders.shopId, shopId)),
      )
      .innerJoin(
        divePackages,
        and(
          eq(divePackages.id, divePackageEntitlements.packageId),
          eq(divePackages.shopId, shopId),
        ),
      )
      .innerJoin(
        orderLineItems,
        and(
          eq(orderLineItems.orderId, divePackageEntitlements.orderId),
          eq(orderLineItems.packageId, divePackageEntitlements.packageId),
          eq(orderLineItems.shopId, shopId),
          eq(orderLineItems.kind, "dive_package"),
        ),
      )
      .where(
        and(
          eq(divePackageEntitlements.shopId, shopId),
          // What a diver can still spend is what the shop still owes: the same
          // rule, so a refunded or lost-dispute package is owed by neither.
          packageOrderStillBacks(),
          lt(divePackageEntitlements.createdAt, asOf),
          or(
            isNull(divePackageEntitlements.consumedAt),
            gte(divePackageEntitlements.consumedAt, asOf),
          ),
          or(
            isNull(divePackageEntitlements.expiresAt),
            gt(divePackageEntitlements.expiresAt, asOf),
          ),
        ),
      )
      .groupBy(orderLineItems.id, orderLineItems.unitAmountCents, divePackages.diveCount),
    "a rehearsal seat spends no package dive",
  );
  let dives = 0;
  let valueCents = 0;
  for (const row of rows) {
    const count = row.dives;
    dives += count;
    valueCents += count * packageDiveValueCents(row);
  }
  return { dives, valueCents };
}

/**
 * The month's divers, and how many had been out with the shop before it.
 *
 * Counted on the basis every other figure on the page uses — active bookings
 * on this month's live departures that were not called off — and "before" means an
 * active booking on a departure that left earlier than this month began, so a
 * diver's second boat this month does not make them a returning diver.
 */
async function returningDivers(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
): Promise<{ total: number; returning: number }> {
  const [row] = await db
    .select({
      total: countDistinct(bookings.personId),
      returning: sql`count(distinct ${bookings.personId}) filter (where exists (
        select 1 from ${bookings} as earlier
        join ${tripsWithDeleted} as earlier_trip on earlier_trip.id = earlier.trip_id
        where earlier.shop_id = ${shopId}
          and earlier.person_id = ${bookings.personId}
          and earlier.status = 'booked'
          and earlier_trip.shop_id = ${shopId}
          and earlier_trip.status = 'scheduled'
          and earlier_trip.deleted_at is null
          and not earlier_trip.is_rehearsal
          and earlier_trip.starts_at < ${startUtc.toISOString()}::timestamptz
      ))`.mapWith(asInteger),
    })
    .from(bookings)
    .innerJoin(
      tripsWithDeleted,
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
        ne(tripsWithDeleted.status, "cancelled"),
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
        gte(tripsWithDeleted.startsAt, startUtc),
        lt(tripsWithDeleted.startsAt, endUtc),
      ),
    );
  return { total: row?.total ?? 0, returning: row?.returning ?? 0 };
}
