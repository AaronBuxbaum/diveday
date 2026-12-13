import {
  and,
  asc,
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
  lte,
  ne,
  not,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { readActiveStaffRoles } from "@/db/accounts/authz";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { DbExecutor } from "@/db/client";
import { tipNetCents } from "@/db/money/tip-amounts";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { queryAll } from "@/db/platform/query-helpers";
import { fareCheckouts, tipCheckouts } from "@/db/schema";
import {
  boats,
  bookingPayments,
  bookings,
  cards,
  checkoutBookingsOfEitherPurpose,
  courses,
  diveSites,
  importedPaymentHistory,
  includingDeleted,
  orders,
  shops,
  tripAssignments,
  tripDives,
  tripLenses,
  trips,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { buddyReferredSeatsForWindow } from "@/features/bookings/buddy-referrals";
import type { ShopYearDay, ShopYearInput } from "@/features/reports/shop-year";
import { canViewShopReports } from "@/lib/accounts/authz";
import { emptyParticipantCounts } from "@/lib/bookings/participant-types";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import { seatListPriceCents } from "@/lib/money/deposits";
import type { MonthRef } from "@/lib/time/calendar";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDaysBounds, shopMonthBounds, wallTimeToUtc } from "@/lib/time/zoned";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import type { MonthlyReportInput, ReportTrip } from "./rules";

/**
 * Owner reporting exposes shop-wide revenue, so it re-checks authorization
 * against the *database* — the signed-in person's live account and role rows —
 * not the roles baked into the JWT at sign-in. A manager demoted, disabled, or
 * deleted mid-session loses the report immediately, closing the same revocation
 * window the export/import surfaces already close (canPersonExportShopData).
 */
export async function canPersonViewShopReports(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const roles = await readActiveStaffRoles(db, shopId, personId);
  return roles !== null && canViewShopReports(roles);
}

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
const ACTIVE_BOOKING_STATUSES = ["booked"] as const;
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
type MoneyRow = { tripId: string; total: unknown; tax?: unknown; passThrough?: unknown };

/**
 * **Each departure's own net**: `getMonthlyReport`'s six
 * booking-borne money reads, each grouped by departure, tallied per departure
 * and in total. The month is the departures' sum plus the money no departure
 * names (counter orders, imported history), so a ledger row's net and the
 * month's figure cannot disagree.
 */
function tallyByDeparture(reads: {
  baseRevenue: readonly MoneyRow[];
  recoveredDeposits: readonly MoneyRow[];
  currentCheckoutTax: readonly MoneyRow[];
  currentPassThrough: readonly MoneyRow[];
  invoiceRevenue: readonly MoneyRow[];
  invoiceBookingAmounts: readonly MoneyRow[];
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
  for (const row of reads.recoveredDeposits) add(row.tripId, row.total, row.tax, row.passThrough);
  for (const row of reads.currentCheckoutTax) add(row.tripId, 0, row.total, 0);
  for (const row of reads.currentPassThrough) add(row.tripId, 0, 0, row.total);
  for (const row of reads.invoiceRevenue) add(row.tripId, row.total, row.tax, row.passThrough);
  for (const row of reads.invoiceBookingAmounts) add(row.tripId, 0, row.total, row.passThrough);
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
  // carry the `trips` view; the seven money queries below (`baseRevenue`,
  // `recoveredDeposits`, `currentCheckoutTax`, `currentPassThrough`,
  // `invoiceRevenue`, `invoiceBookingAmounts`, `tipTotals`) join on this alone.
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

  // Tax for a current booking payment comes from the checkout allocation, but
  // only while that checkout is still the payment row's provider. A later
  // invoice balance replaces the booking payment and has its own tax evidence
  // below; a deposit that it replaced is recovered by the query above.
  const readCurrentCheckoutTax = async () =>
    db
      .select({ tripId: tripsWithDeleted.id, total: sum(checkoutBookingsOfEitherPurpose.taxCents) })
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
        and(
          eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId),
          eq(bookings.shopId, shopId),
        ),
      )
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .innerJoin(
        bookingPayments,
        and(
          eq(bookingPayments.bookingId, checkoutBookingsOfEitherPurpose.bookingId),
          eq(bookingPayments.shopId, shopId),
          eq(bookingPayments.providerRef, fareCheckouts.stripeSessionId),
        ),
      )
      .where(and(inWindow, inArray(bookingPayments.status, [...COLLECTED_PAYMENT_STATUSES])))
      .groupBy(tripsWithDeleted.id);

  // The pass-through line is collected with the checkout but is not the
  // shop's revenue. Match it to the current booking payment by Stripe session
  // id so manual payments remain untouched.
  const readCurrentPassThrough = async () =>
    db
      .select({
        tripId: tripsWithDeleted.id,
        total: sum(checkoutBookingsOfEitherPurpose.passThroughCents),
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
        and(
          eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId),
          eq(bookings.shopId, shopId),
        ),
      )
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .innerJoin(
        bookingPayments,
        and(
          eq(bookingPayments.bookingId, checkoutBookingsOfEitherPurpose.bookingId),
          eq(bookingPayments.shopId, shopId),
          eq(bookingPayments.providerRef, fareCheckouts.stripeSessionId),
        ),
      )
      .where(and(inWindow, inArray(bookingPayments.status, [...COLLECTED_PAYMENT_STATUSES])))
      .groupBy(tripsWithDeleted.id);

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

  // A paid staff invoice normally mirrors its collected total into
  // `booking_payments`, so the revenue query above deliberately excludes it.
  // Its tax and pass-through allocation still belong in separate report lines,
  // matched by providerRef so an unrelated manual payment on the same booking
  // cannot subtract amounts that were not part of the invoice being reported.
  const readInvoiceBookingAmounts = async () =>
    db
      .select({
        tripId: tripsWithDeleted.id,
        total: sum(orders.taxCents),
        passThrough: sum(orders.passThroughCents),
      })
      .from(orders)
      .innerJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .innerJoin(
        bookingPayments,
        and(
          eq(bookingPayments.bookingId, orders.bookingId),
          eq(bookingPayments.shopId, shopId),
          eq(bookingPayments.providerRef, orders.stripeInvoiceId),
        ),
      )
      .where(
        and(
          inWindow,
          eq(orders.shopId, shopId),
          inArray(orders.status, ["paid", "partly_refunded"]),
          gt(orders.amountPaidCents, 0),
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

  // **The row lever W adds to the month** (ADR 20260908-one-hand, decision
  // 6): seats a diver's own link brought. Counted on this window's live
  // departures, the basis every other figure on this page uses, and kept apart
  // from `partnerReferredSeats` above — a hotel and a friend are not the same
  // fact.
  const readBuddyReferredSeats = async () =>
    buddyReferredSeatsForWindow(db, shopId, startUtc, endUtc);

  // Four independent reads per pool wave; queryAll serializes each wave
  // on a pinned transaction. No aggregate depends on another aggregate.
  const [tripRows, waiverRows, baseRevenue, recoveredDeposits] = await queryAll(db, [
    readTripRows,
    () => monthlyWaiverRows(db, shopId, inWindow),
    () => monthlyBaseRevenue(db, shopId, inWindow),
    () => readRecoveredDeposits(db, shopId, inWindow),
  ]);
  const [currentCheckoutTax, currentPassThrough, invoiceRevenue, invoiceBookingAmounts] =
    await queryAll(db, [
      readCurrentCheckoutTax,
      readCurrentPassThrough,
      readInvoiceRevenue,
      readInvoiceBookingAmounts,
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

  // **Each departure's own net**: the six booking-borne reads
  // above by departure, so a row's net and the month are one sum (`tallyByDeparture`).
  const { tripMoney, monthMoney, counterCents } = tallyByDeparture({
    baseRevenue,
    recoveredDeposits,
    currentCheckoutTax,
    currentPassThrough,
    invoiceRevenue,
    invoiceBookingAmounts,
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

// The one thing that current-state row loses: when a deposit is later topped
// up by a balance payment, `setBookingPayment` overwrites the deposit amount
// with the balance, so the base above drops the deposit. Add it back — this
// diver's share of every completed *deposit* checkout whose booking has
// since gone fully `paid`. A booking still `deposit_paid` keeps its deposit in
// the base and is excluded here, so nothing is double-counted.
//
// This seat's own trip ask (`trip_cents`) where the row has one, the same
// basis `markCheckoutPaidBySessionId` allocates on: a snorkeler's deposit is
// not the diver's (ADR 20261007-participant-types).
//
// The share is the money that *settled*, on the same basis as the per-booking
// payment rows the base sums: this diver's asked amount (deposit + their own
// gear) scaled by what Stripe actually collected against what was asked
// (PAY-H1/H2). With no settled figure the checkout's own total stands in, so
// a historical row still contributes exactly what it did before. Rounded per
// row rather than largest-remainder — a report tolerates a sub-cent of drift
// where the payment ledger cannot, and `nullif` keeps a zero-total checkout
// (nothing to recover) out of the sum instead of dividing by zero.
function readRecoveredDeposits(db: DbExecutor, shopId: string, inWindow: SQL | undefined) {
  const recoveredDepositCents = sql<string>`coalesce(sum(round(
  (coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents}) + ${checkoutBookingsOfEitherPurpose.gearCents} + ${checkoutBookingsOfEitherPurpose.passThroughCents})
    * coalesce(${fareCheckouts.settledTotalCents}, ${fareCheckouts.totalCents})::numeric
    / nullif(${fareCheckouts.totalCents}, 0)
)), 0)`;
  // **Like against like.** The recovered *deposit* above is scaled by a
  // tax-inclusive settled total over a pre-tax ask on purpose: that figure
  // feeds `currentRevenueCents`, from which `taxCents` is subtracted once at
  // the end, so the tax has to be in it. This figure is the opposite — it is
  // subtracted from revenue, so carrying the tax into it takes the tax on the
  // fee off a second time and under-states what the shop kept.
  //
  // `settled - tax` is Stripe's own settled figure net of the tax it reported
  // on the same session, which is the pre-tax basis `totalCents` is already on.
  // `null - x` is null, so a row with no settled figure still falls through to
  // the asked total rather than silently subtracting a tax it never collected.
  const recoveredPassThroughCents = sql<string>`coalesce(sum(round(
  ${checkoutBookingsOfEitherPurpose.passThroughCents}
    * greatest(coalesce(
        ${fareCheckouts.settledTotalCents} - coalesce(${fareCheckouts.taxCents}, 0),
        ${fareCheckouts.totalCents}
      ), 0)::numeric
    / nullif(${fareCheckouts.totalCents}, 0)
)), 0)`;
  return db
    .select({
      tripId: tripsWithDeleted.id,
      total: recoveredDepositCents,
      tax: sum(checkoutBookingsOfEitherPurpose.taxCents),
      passThrough: recoveredPassThroughCents,
    })
    .from(fareCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, fareCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
      ),
    )
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .where(
      and(
        inWindow,
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.isDeposit, true),
        eq(fareCheckouts.status, "completed"),
        replacementPaymentOwnsBalance(),
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

/**
 * The departure time of this shop's oldest reportable trip, or null when the
 * shop has never scheduled one. The reports page uses it as the floor of its
 * back arrow: a shop that opened in March should not be handed a control
 * offering to walk back to 1970, and it is the same bound the page clamps a
 * hand-typed `?month=` against. Cancelled trips are excluded for the reason
 * every other aggregate here excludes them — a cancelled boat sailed nothing,
 * so its month is not a month with data.
 */
export async function earliestReportedTripStart(
  db: DbExecutor,
  shopId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), ne(trips.status, "cancelled"), notRehearsal(trips)))
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  return row?.startsAt ?? null;
}

/**
 * The first source-financial day that can affect the report's aggregate. This
 * deliberately follows the same currency/direction/amount gate as
 * `getMonthlyReport`, so the back arrow never reaches backwards merely for
 * an ambiguous receipt that the report itself correctly leaves out.
 */
export async function earliestImportedFinancialHistoryDate(
  db: DbExecutor,
  shopId: string,
  currency = "usd",
): Promise<string | null> {
  const [row] = await db
    .select({ occurredOn: importedPaymentHistory.occurredOn })
    .from(importedPaymentHistory)
    .where(
      and(
        eq(importedPaymentHistory.shopId, shopId),
        eq(importedPaymentHistory.currency, currency),
        isNotNull(importedPaymentHistory.amountCents),
        inArray(importedPaymentHistory.direction, ["payment", "refund"]),
      ),
    )
    .orderBy(asc(importedPaymentHistory.occurredOn))
    .limit(1);
  return row?.occurredOn ?? null;
}

/** How many trips the "Trips this month" table shows per page. */
const REPORT_TRIPS_PAGE_SIZE = PAGE_SIZE.list;

export type MonthlyReportTripPage = {
  trips: ReportTrip[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * The month's trips, one page at a time (ordered by departure, then id for a
 * stable tiebreak) — the "Trips this month" table's own display slice.
 * `getMonthlyReport`'s `trips` array stays unbounded on purpose:
 * `summarizeMonth`'s totals (seat fill, waiver completion, at-capacity count)
 * have to see every trip in the month, not just the page a viewer happens to
 * be looking at, so a shop with a busy month costs the table one page, not
 * the headline numbers going quietly wrong.
 *
 * Offset-paged, like every other paged staff list. It was a forward-only
 * keyset cursor with no way back a page and no count to state
 * (ADR 20260803-one-pagination-model).
 */
export async function pagedMonthlyReportTrips(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  options: { page?: number; limit?: number } = {},
): Promise<MonthlyReportTripPage> {
  const inWindow = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    notRehearsal(tripsWithDeleted),
    gte(tripsWithDeleted.startsAt, startUtc),
    lt(tripsWithDeleted.startsAt, endUtc),
  );

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? REPORT_TRIPS_PAGE_SIZE,
    countRows: async () => {
      // Counted off `trips` alone. The row query below groups over a booking
      // join, so counting *its* rows would need a distinct — the window itself
      // is the honest denominator either way.
      const [counted] = await db
        .select({ total: count() })
        .from(tripsWithDeleted)
        .where(and(inWindow, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)));
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          tripId: tripsWithDeleted.id,
          title: tripsWithDeleted.title,
          startsAt: tripsWithDeleted.startsAt,
          capacity: tripsWithDeleted.capacity,
          activeBookings: count(bookings.id),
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
        .where(and(inWindow, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)))
        .groupBy(
          tripsWithDeleted.id,
          tripsWithDeleted.title,
          tripsWithDeleted.startsAt,
          tripsWithDeleted.capacity,
        )
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(limit)
        .offset(offset),
  });

  const pageRows = paged.rows;
  const tripIds = pageRows.map((row) => row.tripId);

  const waiverRows = tripIds.length
    ? await db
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
        .where(
          and(
            and(inArray(tripsWithDeleted.id, tripIds), notRehearsal(tripsWithDeleted)),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
        .groupBy(tripsWithDeleted.id)
    : [];
  const waiverByTrip = new Map(waiverRows.map((row) => [row.tripId, Number(row.waiverComplete)]));

  const reportTrips: ReportTrip[] = pageRows.map((row) => ({
    tripId: row.tripId,
    title: row.title,
    startsAt: row.startsAt,
    capacity: row.capacity,
    activeBookings: Number(row.activeBookings),
    waiverComplete: waiverByTrip.get(row.tripId) ?? 0,
  }));

  return {
    trips: reportTrips,
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/**
 * How many crew were assigned to each of these trips — the number only, never
 * a cost. DiveDay does not know what a shop pays anybody, so a thin departure
 * that sailed with a full crew is visible here as a fact about staffing, not
 * an inference about money. One batched query rather than one
 * per row, the same shape `courseCrewCountsByTrip` (src/db/training/course-crew-counts.ts) uses for
 * the identical N+1 reason.
 *
 * `trip_assignments` carries no `shop_id` of its own (CR-007) — proven here by
 * joining through `trips`, filtered to `tripIds`, which the caller has already
 * scoped to this shop's own report window.
 */
export async function crewCountsByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, number>> {
  if (tripIds.length === 0) return new Map();
  const rows = await db
    .select({ tripId: tripAssignments.tripId, crewCount: countDistinct(tripAssignments.personId) })
    .from(tripAssignments)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, tripAssignments.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    // diveday:allow-rehearsal: `tripIds` is the caller's, already the board's.
    .where(inArray(tripAssignments.tripId, tripIds))
    .groupBy(tripAssignments.tripId);
  return new Map(rows.map((row) => [row.tripId, Number(row.crewCount)]));
}

/**
 * **The year's money, month by month**: one
 * month report per month of the shop's year that has begun, each over the
 * departures that left before `now`, so the current month reads "so far" and
 * nothing on the books is counted. The year is the season: a
 * season that starts mid-month opens and closes on a part of that month. The
 * year CSV writes one row per entry; the year view sums them through
 * {@link getYearToDate} instead, one read.
 */
export async function getYearMonthInputs(
  db: DbExecutor,
  shopId: string,
  options: {
    timeZone: string;
    currency?: string;
    startsOn: CalendarDate;
    endsOn: CalendarDate;
    now: Date;
  },
): Promise<{ month: MonthRef; input: MonthlyReportInput }[]> {
  const { timeZone, now } = options;
  const window = shopDaysBounds(options.startsOn, options.endsOn, timeZone);
  const months: { month: MonthRef; from: Date; to: Date }[] = [];
  let month: MonthRef = {
    year: Number(options.startsOn.slice(0, 4)),
    month: Number(options.startsOn.slice(5, 7)),
  };
  for (;;) {
    const bounds = shopMonthBounds(month, timeZone);
    const from = bounds.from > window.from ? bounds.from : window.from;
    if (from >= window.to || from >= now) break;
    const to = [bounds.to, window.to, now].reduce((left, right) => (right < left ? right : left));
    months.push({ month, from, to });
    month =
      month.month === 12
        ? { year: month.year + 1, month: 1 }
        : { ...month, month: month.month + 1 };
  }
  return queryAll(
    db,
    months.map(({ month, from, to }) => async () => {
      const input = await getMonthlyReport(db, shopId, from, to, options);
      return { month, input };
    }),
  );
}

/**
 * The year so far as one month report: every departure of the shop's year
 * that left before `now`. Revenue, tax and tips add across departures, so
 * this is the sum of {@link getYearMonthInputs}' rows in one read.
 */
export async function getYearToDate(
  db: DbExecutor,
  shopId: string,
  options: {
    timeZone: string;
    currency?: string;
    startsOn: CalendarDate;
    endsOn: CalendarDate;
    now: Date;
  },
): Promise<MonthlyReportInput> {
  const { from, to } = shopDaysBounds(options.startsOn, options.endsOn, options.timeZone);
  return getMonthlyReport(db, shopId, from, to < options.now ? to : options.now, options);
}

/**
 * **The shop's year** (ADR 20260908-one-hand, decision 6, lever T) — one read
 * over the departures that sailed and the divers who boarded them, in the
 * shop's own zone.
 *
 * Why, at length: `docs/engineering/code-notes/features-reports-reporting-store.md`, "getShopYear".
 */
export async function getShopYear(
  db: DbExecutor,
  shopId: string,
  options: { timeZone: string; startsOn: CalendarDate; endsOn: CalendarDate; now?: Date },
): Promise<ShopYearInput> {
  const { timeZone, startsOn, endsOn } = options;
  const now = options.now ?? nowDate();
  const today = calendarDateInTimezone(now, timeZone);
  const year = Number(startsOn.slice(0, 4));
  // Nothing after today is ever drawn: the year is what happened, never what
  // is on the books.
  const lastDay = today < endsOn ? today : endsOn;

  const { from, to } = shopDaysBounds(startsOn, endsOn, timeZone);
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);

  const sailedInYear = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    gte(tripsWithDeleted.startsAt, from),
    lt(tripsWithDeleted.startsAt, to),
    lte(tripsWithDeleted.startsAt, sailedBy),
  );

  // `::text` on the bound zone, not decoration: `AT TIME ZONE` has both a
  // `text` and an `interval` overload, and an untyped parameter leaves
  // Postgres to pick between them. Grouped **by ordinal** for the reason
  // `pagedOrdersByDay` writes down: drizzle binds a fresh placeholder on every
  // embed, so a re-emitted expression is `$3` where the select is `$1` and
  // Postgres refuses the query naming a column the GROUP BY plainly contains.
  const localDay = sql<string>`to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD')`;

  const localMonth = sql<string>`to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM')`;
  // **Divers are people**: `countDistinct` on the person, as
  // `seasonScale` counts the home's season, so the year and the hundredth-diver
  // line agree. Seats aboard stay a count of bookings: they fill the strip.
  const seated = and(
    eq(bookings.tripId, tripsWithDeleted.id),
    eq(bookings.shopId, shopId),
    inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
  );

  const [dayRows, diverRows, monthRows, windowDivers, boatRows, siteRows, firstSailed] =
    await queryAll(db, [
      () =>
        db
          .select({ day: localDay, boats: count(), seats: sum(tripsWithDeleted.capacity) })
          .from(tripsWithDeleted)
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          )
          .groupBy(sql`1`),
      () =>
        db
          .select({
            day: localDay,
            divers: countDistinct(bookings.personId),
            aboard: count(bookings.id),
          })
          .from(tripsWithDeleted)
          .innerJoin(bookings, seated)
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          )
          .groupBy(sql`1`),
      () =>
        db
          .select({ month: localMonth, divers: countDistinct(bookings.personId) })
          .from(tripsWithDeleted)
          .innerJoin(bookings, seated)
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          )
          .groupBy(sql`1`),
      () =>
        db
          .select({ divers: countDistinct(bookings.personId) })
          .from(tripsWithDeleted)
          .innerJoin(bookings, seated)
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          ),
      // Days per hull, not departures per hull: a boat that goes out twice in a
      // day was at sea once. A departure with no boat on it contributes to the
      // year's other figures and to no hull's count.
      () =>
        db
          .select({
            name: boats.name,
            days: sql<number>`count(distinct to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD'))`,
          })
          .from(tripsWithDeleted)
          .innerJoin(boats, and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, shopId)))
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          )
          .groupBy(boats.id, boats.name),
      // The times a site was dived, from the day's plan. `trip_dives` carries no
      // `shop_id` of its own (CR-007), so it is reached only through `trips`,
      // and the site is scoped to the shop as well.
      () =>
        db
          .select({
            siteId: diveSites.id,
            name: diveSites.name,
            deletedAt: diveSites.deletedAt,
            times: count(),
          })
          .from(tripDives)
          .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripDives.tripId))
          .innerJoin(
            diveSites,
            and(eq(diveSites.id, tripDives.diveSiteId), eq(diveSites.shopId, shopId)),
          )
          .where(
            and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
          )
          .groupBy(diveSites.id, diveSites.name, diveSites.deletedAt),
      // The shop's first day at sea, ever — the "since May" rule's only input.
      () =>
        db
          .select({ startsAt: sql<Date | null>`min(${trips.startsAt})` })
          .from(trips)
          .where(
            and(
              eq(trips.shopId, shopId),
              ne(trips.status, "cancelled"),
              lte(trips.startsAt, sailedBy),
              notRehearsal(trips),
            ),
          ),
    ]);

  const diversByDay = new Map(diverRows.map((row) => [row.day, row]));
  const days: ShopYearDay[] = dayRows
    .map((row) => ({
      day: row.day,
      boats: Number(row.boats),
      divers: Number(diversByDay.get(row.day)?.divers ?? 0),
      aboard: Number(diversByDay.get(row.day)?.aboard ?? 0),
      seats: Number(row.seats ?? 0),
    }))
    .sort((left, right) => (left.day < right.day ? -1 : left.day > right.day ? 1 : 0));

  const firstSailedAt = firstSailed[0]?.startsAt ?? null;
  const firstSailedDay = firstSailedAt
    ? calendarDateInTimezone(new Date(firstSailedAt), timeZone)
    : null;
  const openedThisYear =
    firstSailedDay !== null && firstSailedDay > startsOn && firstSailedDay <= lastDay;
  const firstDay = openedThisYear && firstSailedDay ? firstSailedDay : startsOn;

  return {
    year,
    startsOn,
    endsOn,
    firstDay,
    lastDay,
    openedThisYear,
    today,
    divers: Number(windowDivers[0]?.divers ?? 0),
    monthDivers: monthRows.map((row) => ({ month: row.month, divers: Number(row.divers) })),
    days: days.filter((day) => day.day >= firstDay),
    boats: boatRows
      .map((row) => ({ name: row.name, days: Number(row.days) }))
      .sort((left, right) => right.days - left.days || left.name.localeCompare(right.name)),
    sites: siteRows
      .map((row) => ({
        siteId: row.siteId,
        name: row.name,
        times: Number(row.times),
        live: row.deletedAt === null,
      }))
      .sort((left, right) => right.times - left.times || left.name.localeCompare(right.name)),
  };
}

/** One weekday's booking lead time, in the shop's own zone. */
export type WeekdayLeadTime = {
  /** ISO weekday of the departure, 1 Monday to 7 Sunday. */
  isoWeekday: number;
  /** Seats behind the figure. */
  seats: number;
  /** Half the seats were booked at least this many whole days before the boat left. */
  medianDays: number;
  /** Share of seats booked in the last three days before departure, 0 to 1. */
  lastThreeDaysShare: number;
};

/**
 * **How far ahead each day's boats sell** (glossary "Booking lead time"): every seat that held on a
 * departure that sailed in
 * `[startUtc, endUtc)`, its booking time joined to its departure time,
 * grouped by the departure's weekday in the shop's zone.
 *
 * Boat departures only, never a shore day, a pool session or a course
 * session (dive-domain review F6), and whole calendar days in the shop's zone
 * (N2). Seats that held only (`booked`, checked in or not): a cancelled booking is
 * not a sale. The shop's own rehearsals and deleted departures stay out, as every
 * other Reports figure keeps them out. The caller decides how much history is
 * enough to say anything (`src/features/reports/lead-time.ts`).
 */
export async function bookingLeadTimes(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date; timeZone: string },
): Promise<WeekdayLeadTime[]> {
  // Calendar days in the shop's zone (dive-domain review N2): booked at 6 pm
  // for the 8 am boat is the night before, a day ahead, not "on the day".
  const leadDays = sql<number>`greatest((${tripsWithDeleted.startsAt} at time zone ${window.timeZone}::text)::date - (${bookings.createdAt} at time zone ${window.timeZone}::text)::date, 0)`;
  const rows = await db
    .select({
      isoWeekday: sql<number>`extract(isodow from ${tripsWithDeleted.startsAt} at time zone ${window.timeZone}::text)`,
      seats: count(bookings.id),
      medianDays: sql<number>`percentile_disc(0.5) within group (order by ${leadDays})`,
      lastThree: sql<number>`count(*) filter (where ${leadDays} < 3)`,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
        ne(tripsWithDeleted.status, "cancelled"),
        // Boats, as the words say (dive-domain review F6): a course session
        // sells with its course weeks ahead and would pull the boats' figure.
        eq(tripsWithDeleted.diveMode, "boat"),
        isNull(tripsWithDeleted.courseId),
        gte(tripsWithDeleted.startsAt, window.startUtc),
        lt(tripsWithDeleted.startsAt, window.endUtc),
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
      ),
    )
    .groupBy(sql`1`);
  return rows
    .map((row) => {
      const seats = Number(row.seats);
      return {
        isoWeekday: Number(row.isoWeekday),
        seats,
        medianDays: Number(row.medianDays ?? 0),
        lastThreeDaysShare: seats > 0 ? Number(row.lastThree) / seats : 0,
      };
    })
    .sort((left, right) => left.isoWeekday - right.isoWeekday);
}

/** The cards this shop issued in a window, by level. */
export type CertifiedHere = {
  total: number;
  byLevel: { level: CertificationLevel; count: number }[];
};

/**
 * **"Certifications issued here"**: the cards this shop's own
 * instructors issued (`issued_by_shop_at`, ADR
 * 20260824-shop-issued-certification-is-verified) in `[startUtc, endUtc)`,
 * anchored to the tap that issued them. A card since deleted is not counted:
 * the shop took it back. Levels in the order the most were issued.
 */
export async function certifiedHere(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date },
): Promise<CertifiedHere> {
  const rows = await db
    .select({ level: levelCardLevel, count: count() })
    .from(cards)
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.kind, "level"),
        isNotNull(cards.issuedByShopAt),
        isNull(cards.deletedAt),
        gte(cards.issuedByShopAt, window.startUtc),
        lt(cards.issuedByShopAt, window.endUtc),
      ),
    )
    .groupBy(cards.level);
  const byLevel = rows
    .map((row) => ({ level: row.level, count: Number(row.count) }))
    .sort((left, right) => right.count - left.count || left.level.localeCompare(right.level));
  return { total: byLevel.reduce((sum, row) => sum + row.count, 0), byLevel };
}

/** One crew member's year: certifications issued and boat days at sea. */
export type CrewYear = { certified: number; daysAtSea: number };

/**
 * **Each team member's year**: the cards they issued
 * and the shop-local days they were on a departure that sailed, for the Team
 * cards. Days, not departures, the year view's own rule; a departure counts
 * once it has sailed (`DEPARTURE_BUFFER_MS`), and never a cancelled one.
 */
export async function crewYearFacts(
  db: DbExecutor,
  shopId: string,
  options: { timeZone: string; year: number; now: Date },
): Promise<Map<string, CrewYear>> {
  const { timeZone, year, now } = options;
  const from = wallTimeToUtc({ year, month: 1, day: 1, hour: 0, minute: 0 }, timeZone);
  const to = wallTimeToUtc({ year: year + 1, month: 1, day: 1, hour: 0, minute: 0 }, timeZone);
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const [issued, days] = await queryAll(db, [
    () =>
      db
        .select({ personId: cards.issuedByPersonId, certified: count() })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "level"),
            isNotNull(cards.issuedByPersonId),
            isNull(cards.deletedAt),
            gte(cards.issuedByShopAt, from),
            lt(cards.issuedByShopAt, to),
          ),
        )
        .groupBy(cards.issuedByPersonId),
    () =>
      db
        .select({
          personId: tripAssignments.personId,
          days: sql<number>`count(distinct to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD'))`,
        })
        .from(tripAssignments)
        .innerJoin(
          tripsWithDeleted,
          and(
            and(
              eq(tripsWithDeleted.id, tripAssignments.tripId),
              eq(tripsWithDeleted.shopId, shopId),
            ),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
        .where(
          and(
            ne(tripsWithDeleted.status, "cancelled"),
            // At sea: boats only, never a shore day or a pool session (review N1).
            eq(tripsWithDeleted.diveMode, "boat"),
            gte(tripsWithDeleted.startsAt, from),
            lt(tripsWithDeleted.startsAt, to),
            lte(tripsWithDeleted.startsAt, sailedBy),
            notRehearsal(tripsWithDeleted),
          ),
        )
        .groupBy(tripAssignments.personId),
  ]);
  const facts = new Map<string, CrewYear>();
  for (const row of issued) {
    if (!row.personId) continue;
    facts.set(row.personId, { certified: Number(row.certified), daysAtSea: 0 });
  }
  for (const row of days) {
    const seen = facts.get(row.personId) ?? { certified: 0, daysAtSea: 0 };
    facts.set(row.personId, { ...seen, daysAtSea: Number(row.days) });
  }
  return facts;
}

/** A later invoice owns the balance; a retained mixed pointer does not. */
function replacementPaymentOwnsBalance() {
  return and(
    eq(bookingPayments.status, "paid"),
    sql`${bookingPayments.providerRef} is distinct from ${fareCheckouts.stripeSessionId}`,
  );
}
