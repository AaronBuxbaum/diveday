import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { openGearReservation } from "@/db/gear/gear";
import { type OffsetPage, offsetPage } from "@/db/platform/paging";
import { unshownOrder } from "@/db/platform/query-helpers";
import { asInteger, asText } from "@/db/platform/sql-values";
import {
  bookingPayments,
  bookings,
  gearItems,
  gearReservations,
  includingRemoved,
  type OrderStatus,
  orders,
  type PaymentStatus,
  peopleWithRemoved,
  trips,
} from "@/db/schema/index";
import { counterRentalWaiverStandings } from "@/features/gear/counter-rental-reads";
import {
  type CounterRentalWaiverStanding,
  counterRentalWaiverStanding,
} from "@/lib/gear/counter-rentals";
import type { GearItemKind } from "@/lib/gear/gear";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { type GearRentalHolder, groupGearRentals } from "./rules";

/**
 * **What a rental's money says.** The booking's order when one was raised
 * against it (the billing record of record), otherwise the booking's own
 * payment row — the same order of precedence the diver record's money word
 * reads (`bookingMoneyStatusKey`), so one booking never reads "Paid" on one
 * screen and "Unpaid" on the next. A counter rental's is the order its rows
 * point at (`gear_reservations.order_id`, written by
 * `src/features/gear/gear-counter-rentals.ts`). Null when nothing has been raised:
 * nothing is owed until something is, and a counter rental paid in cash with
 * no invoice has no money fact to show.
 */
export type GearRentalMoney =
  | { source: "order"; status: OrderStatus; orderId: string }
  | { source: "payment"; status: PaymentStatus };

/** One open reservation, as the Rentals view reads it. */
export type GearRentalUnit = {
  reservationId: string;
  gearItemId: string;
  label: string;
  kind: GearItemKind;
  size: string | null;
  reservedFrom: CalendarDate;
  reservedUntil: CalendarDate;
  checkedOutAt: Date | null;
  holderPersonId: string;
  holderName: string;
  bookingId: string | null;
  /** A counter rental's transaction stamp, its identity with the person; null on a trip rental. */
  counterRentalStamp: string | null;
  /** The invoice a counter rental was billed on, if any; null on a trip rental. */
  counterOrderId: string | null;
  tripId: string | null;
  tripTitle: string | null;
  tripStartsAt: Date | null;
  money: GearRentalMoney | null;
};

export type GearRentalsPage = OffsetPage<GearRentalHolder<GearRentalUnit>> & {
  /**
   * Where each counter-rental holder on the page stands with the shop's
   * release (H-20261008-counter-rental-waiver-informs), said on their counter rows and never a
   * gate. A trip rental's waiver is the booking's readiness, said on the
   * departure, so only a holder with a counter rental on the page is read.
   * A current release carries the days of an earlier refusal or an open
   * referral it stands over, so the list warns as the ticket does.
   */
  counterWaivers?: ReadonlyMap<string, CounterRentalWaiverStanding>;
};

/**
 * **Every open rental the shop has, by holder** — trip rentals and counter
 * rentals in one list (plan `rental-tracking`, layer 2).
 *
 * Open means not yet returned, which takes in the window running today, the
 * lapsed one nobody closed, and every reservation that starts later. The two
 * holder shapes arrive through left joins — a booking's diver, or the person a
 * counter rental names — so neither shape can drop the other's rows the way a
 * booking-only inner join would.
 *
 * Paged by holder rather than by unit, so one diver's set never splits across
 * two pages; the count is the holders the fold makes from the same rows
 * (ADR 20260803-one-pagination-model). The rows are bounded by the shop's live
 * reservations, not by its history, which is what makes reading them whole
 * and paging the fold affordable.
 */
export async function listGearRentals(
  db: AppDb,
  shopId: string,
  options: {
    todayLocal: CalendarDate;
    page?: number;
    pageSize?: number;
    /** The shop's zone; given, the page carries `counterWaivers` (H-20261008-counter-rental-waiver-informs). */
    timezone?: string;
  },
): Promise<GearRentalsPage> {
  const units = await listOpenRentalUnits(db, shopId);
  const holders = groupGearRentals(units, options.todayLocal);
  const page = await offsetPage({
    page: options.page,
    pageSize: options.pageSize ?? 20,
    countRows: async () => holders.length,
    fetchRows: async (offset, limit) => holders.slice(offset, offset + limit),
  });
  if (!options.timezone) return page;
  const standings = await counterRentalWaiverStandings(db, {
    shopId,
    timezone: options.timezone,
    personIds: page.rows
      .filter((holder) => holder.rentals.some((rental) => !rental.bookingId))
      .map((holder) => holder.personId),
  });
  const timezone = options.timezone;
  const counterWaivers = new Map(
    [...standings].map(
      ([personId, status]) => [personId, counterRentalWaiverStanding(status, timezone)] as const,
    ),
  );
  return { ...page, counterWaivers };
}

/** How many people hold an open rental — the number the register's chip states. */
export async function countGearRentalHolders(db: AppDb, shopId: string): Promise<number> {
  const [row] = await db
    .select({
      value:
        sql`count(distinct coalesce(${gearReservations.personId}, ${bookings.personId}))::int`.mapWith(
          asInteger,
        ),
    })
    .from(gearReservations)
    .innerJoin(
      gearItems,
      and(
        eq(gearItems.id, gearReservations.gearItemId),
        eq(gearItems.shopId, shopId),
        isNull(gearItems.deletedAt),
      ),
    )
    .leftJoin(
      bookings,
      and(eq(bookings.id, gearReservations.bookingId), eq(bookings.shopId, shopId)),
    )
    // No `deleted_at` filter on people, on purpose: a deleted person still holds
    // the gear until it comes back, and the list must keep naming them.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, sql`coalesce(${gearReservations.personId}, ${bookings.personId})`),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .where(and(eq(gearReservations.shopId, shopId), openGearReservation()));
  return row?.value ?? 0;
}

async function listOpenRentalUnits(db: AppDb, shopId: string): Promise<GearRentalUnit[]> {
  const rows = await db
    .select({
      reservationId: gearReservations.id,
      gearItemId: gearItems.id,
      label: gearItems.label,
      kind: gearItems.kind,
      size: gearItems.size,
      reservedFrom: gearReservations.reservedFrom,
      reservedUntil: gearReservations.reservedUntil,
      checkedOutAt: gearReservations.checkedOutAt,
      holderPersonId: peopleWithRemoved.id,
      holderName: peopleWithRemoved.fullName,
      bookingId: bookings.id,
      // Full precision, as `gear-counter-rentals.ts` groups: two rentals a
      // microsecond apart are two rentals, which a millisecond `Date` cannot tell.
      counterRentalStamp:
        sql`case when ${gearReservations.bookingId} is null then ${gearReservations.createdAt}::text end`
          .mapWith(asText)
          .nullable(),
      counterOrderId: gearReservations.orderId,
      tripId: trips.id,
      tripTitle: trips.title,
      tripStartsAt: trips.startsAt,
    })
    .from(gearReservations)
    // A deleted unit is off the register and off every list of it.
    .innerJoin(
      gearItems,
      and(
        eq(gearItems.id, gearReservations.gearItemId),
        eq(gearItems.shopId, shopId),
        isNull(gearItems.deletedAt),
      ),
    )
    // Both holder shapes (ADR 20260815-minimal-gear-register): the booking's
    // diver, or the person a counter rental names.
    // Every joined row carries the shop condition as defense-in-depth, so a
    // mismatched row can never put another tenant's name on this page.
    .leftJoin(
      bookings,
      and(eq(bookings.id, gearReservations.bookingId), eq(bookings.shopId, shopId)),
    )
    // No `deleted_at` filter on people, on purpose: a deleted person still holds
    // the gear until it comes back, and the list must keep naming them.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, sql`coalesce(${gearReservations.personId}, ${bookings.personId})`),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .leftJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .where(and(eq(gearReservations.shopId, shopId), openGearReservation()))
    .orderBy(asc(gearReservations.reservedUntil), asc(gearItems.kind), asc(gearItems.label));

  const bookingIds = [...new Set(rows.flatMap((row) => (row.bookingId ? [row.bookingId] : [])))];
  const counterOrderIds = [
    ...new Set(
      rows.flatMap((row) => (!row.bookingId && row.counterOrderId ? [row.counterOrderId] : [])),
    ),
  ];
  const [money, counterMoney] = await Promise.all([
    moneyByBooking(db, shopId, bookingIds),
    moneyByOrder(db, shopId, counterOrderIds),
  ]);
  // A rental is billed once, but its rows may not all carry the link; any row
  // of the same rental that names an order speaks for the rest.
  const counterOrderByRental = new Map<string, string>();
  for (const row of rows) {
    if (row.bookingId || !row.counterOrderId) continue;
    counterOrderByRental.set(`${row.holderPersonId}:${row.counterRentalStamp}`, row.counterOrderId);
  }
  return rows.map((row) => {
    if (row.bookingId) return { ...row, money: money.get(row.bookingId) ?? null };
    const orderId = counterOrderByRental.get(`${row.holderPersonId}:${row.counterRentalStamp}`);
    return { ...row, money: orderId ? (counterMoney.get(orderId) ?? null) : null };
  });
}

/** A counter rental's money word: the status of the order its rows point at, shop-scoped. */
async function moneyByOrder(
  db: AppDb,
  shopId: string,
  orderIds: readonly string[],
): Promise<Map<string, GearRentalMoney>> {
  const byOrder = new Map<string, GearRentalMoney>();
  if (orderIds.length === 0) return byOrder;
  const rows = await db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), inArray(orders.id, [...orderIds])));
  for (const row of rows) {
    byOrder.set(row.id, { source: "order", status: row.status, orderId: row.id });
  }
  return byOrder;
}

/**
 * Each booking's money word, two reads for the whole page rather than two per
 * row: the newest order raised against the booking, else its payment row.
 */
async function moneyByBooking(
  db: AppDb,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, GearRentalMoney>> {
  const byBooking = new Map<string, GearRentalMoney>();
  if (bookingIds.length === 0) return byBooking;
  const [orderRows, paymentRows] = await Promise.all([
    db
      .select({ id: orders.id, bookingId: orders.bookingId, status: orders.status })
      .from(orders)
      .where(and(eq(orders.shopId, shopId), inArray(orders.bookingId, [...bookingIds])))
      .orderBy(...unshownOrder(desc(orders.createdAt), desc(orders.id))),
    db
      .select({ bookingId: bookingPayments.bookingId, status: bookingPayments.status })
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.shopId, shopId),
          inArray(bookingPayments.bookingId, [...bookingIds]),
        ),
      ),
  ]);
  for (const row of orderRows) {
    if (!row.bookingId || byBooking.has(row.bookingId)) continue;
    byBooking.set(row.bookingId, { source: "order", status: row.status, orderId: row.id });
  }
  for (const row of paymentRows) {
    if (byBooking.has(row.bookingId)) continue;
    byBooking.set(row.bookingId, { source: "payment", status: row.status });
  }
  return byBooking;
}
