import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import {
  LEDGER_ENTRY_KINDS,
  type SeatPaymentRow,
  seatLedgerEntries,
  seatPaymentsByIds,
} from "@/db/money/seat-payments";
import { type OffsetPage, offsetPage } from "@/db/platform/paging";
import { queryAll } from "@/db/platform/query-helpers";
import { asInstant, asInteger, asOneOf, asText } from "@/db/platform/sql-values";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  ORDER_PAGE_SIZE,
  type ShopOrderFilter,
  type ShopOrderListRow,
  shopOrderWhere,
} from "./list";

/**
 * One row of the Money ledger: an order, or a seat a diver paid for online at
 * booking (`src/db/money/seat-payments.ts`). Both are
 * money the shop took, and a ledger that listed only one of them disagreed
 * with Reports by the shop's main revenue stream.
 */
export type LedgerRow =
  | ({ kind: "order" } & ShopOrderListRow)
  | { kind: "seat"; seat: SeatPaymentRow };

/**
 * One shop-local day of the order ledger: the rows that landed on this page,
 * and the two facts the day's header owns for all of them.
 */
export type OrdersDayGroup = {
  /** The shop-local calendar day. */
  day: CalendarDate;
  /** This day's rows *on this page*, newest first. */
  orders: LedgerRow[];
  /** Every row this day holds under the active filter — not just this page's. */
  count: number;
  /**
   * What the day is worth under the active filter — the whole day's, never the
   * page slice's — in minor units, **one entry per currency the day's money
   * was actually charged in**, largest first.
   *
   * Almost always exactly one: a shop declares a single `shops.currency` (ADR
   * 20260731-shop-currency) and every new row takes it. But that setting is
   * deliberately changeable after money has been taken — settled rows keep
   * their own currency and nothing is converted — so a day straddling the
   * change holds two, and a single figure denominated in the *current* setting
   * would re-price rows that were charged in the old one. DiveDay holds no
   * exchange rates, so the only honest answer is to keep them apart.
   */
  subtotals: readonly { currency: string; cents: number }[];
  /** This day's rows began on the previous page, so its header is a restatement. */
  continued: boolean;
};

/**
 * The currency a day is mostly worth leads, so a shop that changed the setting
 * still reads its own money first. The code breaks the tie, so a day whose two
 * currencies happen to net the same figure renders in a stable order.
 */
function byLargest(a: { currency: string; cents: number }, b: { currency: string; cents: number }) {
  // A plain comparison, not `localeCompare`: these are ASCII ISO 4217 codes,
  // and a collator would be an `Intl` construction per sort in `src/db`.
  return b.cents - a.cents || (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0);
}

/**
 * Every entry of the ledger under the filter, orders and seat payments as one
 * list: the kind, the id, the instant it belongs to, the name it sorts by, and
 * what it is worth. Paging, the total and the day subtotals all read this one
 * union, so they can never disagree about which rows exist.
 */
function ledgerEntries(db: DbExecutor, shopId: string, filter: ShopOrderFilter) {
  const orderEntries = db
    .select({
      kind: sql`'order'`.mapWith(asOneOf(LEDGER_ENTRY_KINDS)).as("kind"),
      id: sql`${orders.id}`.mapWith(asText).as("id"),
      at: sql`${orders.createdAt}`.mapWith(asInstant).as("at"),
      personName: sql`coalesce(${peopleWithRemoved.fullName}, '')`
        .mapWith(asText)
        .as("person_name"),
      currency: sql`${orders.currency}`.mapWith(asText).as("currency"),
      // `status = 'void'` contributes 0; everything else contributes what is
      // left after refunds.
      netCents:
        sql`case when ${orders.status} = 'void' then 0 else ${orders.totalCents} - ${orders.refundedCents} end`
          .mapWith(asInteger)
          .as("net_cents"),
    })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    .leftJoin(bookings, eq(bookings.id, orders.bookingId))
    .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(shopOrderWhere(shopId, filter));
  return unionAll(orderEntries, seatLedgerEntries(db, shopId, filter)).as("ledger_entries");
}

/**
 * **The Money ledger, grouped into the days its rows belong to** — ADR
 * 20260827-clearwater-surface-language, decision 7. The day owns the date and
 * the day's count and subtotal; a row is a diver, a departure, and an amount,
 * and never repeats what its group already said.
 *
 * A row is an order or a seat paid online at booking (`LedgerRow`), read
 * through one union (`ledgerEntries`) and then filled in by kind, one query
 * per kind whatever the page size.
 *
 * Three things are worth knowing about the arithmetic, because they are what
 * make a group header honest:
 *
 * - **The page slices rows, not days.** "Page 3 of 8" counts ledger rows, and
 *   groups are how this page's rows are *drawn*, not a second pagination unit.
 * - **A day's count and subtotal cover the whole day**, computed by one
 *   aggregate over the same union as the rows — the pager-scope rule of ADR
 *   20260803-one-pagination-model, applied to a subtotal instead of a total.
 *   A day split by a page boundary therefore states the same subtotal on both
 *   pages, and the second one says `continued` so a reader is never told the
 *   same money twice as if it were new.
 * - **The subtotal is the money, not the sum of the printed amounts.** A void
 *   order contributes nothing and a refunded one contributes its net, because
 *   the question a shop asks a day's foot is "what came in". A row still
 *   prints its own amount — the exceptional status beside it is what says why
 *   the column and the subtotal disagree. Revenue proper is the monthly
 *   report's, not this ledger's.
 *
 * The days are sliced out of the aggregate by cumulative count rather than by
 * re-deriving each row's local day in JavaScript: the aggregate and the rows
 * then cannot disagree about where a day starts, however Postgres and the
 * runtime each spell the shop's zone.
 */
export async function pagedOrdersByDay(
  db: DbExecutor,
  shopId: string,
  /** The shop's own zone — the day a row belongs to is the day the shop was in. */
  timeZone: string,
  filter: ShopOrderFilter = {},
  page: { page?: number; pageSize?: number } = {},
): Promise<{ groups: OrdersDayGroup[]; page: OffsetPage<LedgerRow> }> {
  const entries = ledgerEntries(db, shopId, filter);
  // `::text` on the bound zone, not decoration: `AT TIME ZONE` has both a
  // `text` and an `interval` overload, and an untyped parameter leaves Postgres
  // to pick between them.
  const localDay = sql`to_char(${entries.at} at time zone ${timeZone}::text, 'YYYY-MM-DD')`.mapWith(
    asText,
  );
  const [paged, perCurrency] = await queryAll(db, [
    () =>
      offsetPage({
        page: page.page,
        pageSize: page.pageSize ?? ORDER_PAGE_SIZE,
        countRows: async () => {
          const [counted] = await db.select({ total: count() }).from(entries);
          return counted?.total ?? 0;
        },
        fetchRows: (pageOffset, limit) =>
          db
            .select({ kind: entries.kind, id: entries.id })
            .from(entries)
            // The diver's name, then the id, break ties on the non-unique
            // timestamp: the id so a row can never land on two pages (or on
            // none) just because it shares a second with its neighbour, the
            // name first so a frozen test clock does not hand the order to a
            // random uuid.
            .orderBy(desc(entries.at), asc(entries.personName), desc(entries.id))
            .limit(limit)
            .offset(pageOffset),
      }),
    () =>
      db
        .select({
          day: localDay,
          // Grouped alongside the day, never summed across: a stored amount is
          // an integer count of *this* currency's minor units, and ¥ and $ do
          // not even share an exponent.
          currency: entries.currency,
          count: count(),
          subtotalCents: sql`coalesce(sum(${entries.netCents}), 0)`.mapWith(asInteger),
        })
        .from(entries)
        // **By ordinal, not by re-emitting the expression.** drizzle binds a
        // fresh placeholder on every embed, so a select reading `$1` and a
        // group-by reading `$3` are different expressions to Postgres (42803).
        .groupBy(sql`1`, sql`2`)
        .orderBy(sql`1 desc`, sql`2`),
  ]);
  const rows = await ledgerRowsFor(db, shopId, paged.rows);

  // Back to one entry per day. Ordered by the day descending above, so the
  // insertion order here *is* the render order and nothing re-sorts by a date
  // string.
  const dayTotals = perCurrency.reduce<
    { day: string; count: number; subtotals: { currency: string; cents: number }[] }[]
  >((days, row) => {
    const day = days.at(-1)?.day === row.day ? days.at(-1) : undefined;
    const entry = day ?? { day: row.day, count: 0, subtotals: [] };
    if (!day) days.push(entry);
    entry.count += row.count;
    entry.subtotals.push({ currency: row.currency, cents: row.subtotalCents });
    return days;
  }, []);
  for (const day of dayTotals) day.subtotals.sort(byLargest);

  const offset = (paged.page - 1) * paged.pageSize;
  const end = offset + rows.length;
  const groups: OrdersDayGroup[] = [];
  let taken = 0;
  let cursor = 0;
  for (const day of dayTotals) {
    const start = cursor;
    const stop = cursor + day.count;
    cursor = stop;
    if (stop <= offset) continue;
    if (start >= end) break;
    const slice = Math.min(stop, end) - Math.max(start, offset);
    groups.push({
      day: day.day,
      orders: rows.slice(taken, taken + slice),
      count: day.count,
      subtotals: day.subtotals,
      continued: start < offset,
    });
    taken += slice;
  }
  // Only reachable if a row was written between the queries above, which
  // would shift every day's count under the slice arithmetic. The leftover
  // rows are still this page's rows and still have to render, so they take the
  // day they belong to and a subtotal covering only themselves — a momentary
  // undercount beats a page that silently drops money.
  if (taken < rows.length) {
    const rest = rows.slice(taken);
    const first = rest[0];
    const at = first ? ledgerRowAt(first) : nowDate();
    const subtotals = new Map<string, number>();
    for (const row of rest) {
      const { currency, cents } = ledgerRowNet(row);
      subtotals.set(currency, (subtotals.get(currency) ?? 0) + cents);
    }
    groups.push({
      day: calendarDateInTimezone(at, timeZone),
      orders: rest,
      count: rest.length,
      subtotals: [...subtotals].map(([currency, cents]) => ({ currency, cents })).sort(byLargest),
      continued: false,
    });
  }

  return { groups, page: { ...paged, rows } };
}

function ledgerRowAt(row: LedgerRow): Date {
  return row.kind === "order" ? row.order.createdAt : row.seat.paidAt;
}

function ledgerRowNet(row: LedgerRow): { currency: string; cents: number } {
  if (row.kind === "seat") {
    return { currency: row.seat.currency, cents: row.seat.amountCents - row.seat.refundedCents };
  }
  const { order } = row;
  return {
    currency: order.currency,
    cents: order.status === "void" ? 0 : order.totalCents - order.refundedCents,
  };
}

/**
 * The page's entries, filled in by kind in the union's order: one query for
 * the orders and one for the seat payments, whatever the page size.
 */
async function ledgerRowsFor(
  db: DbExecutor,
  shopId: string,
  entries: readonly { kind: "order" | "seat"; id: string }[],
): Promise<LedgerRow[]> {
  const orderIds = entries.filter((entry) => entry.kind === "order").map((entry) => entry.id);
  const seatIds = entries.filter((entry) => entry.kind === "seat").map((entry) => entry.id);
  const [orderRows, seats] = await queryAll(db, [
    // Both reads run whatever the page holds, so a page costs the same however
    // its rows divide between the kinds (`query-budgets.test.ts`).
    () =>
      db
        .select({ order: orders, person: peopleWithRemoved, trip: tripsWithDeleted })
        .from(orders)
        .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
        .leftJoin(bookings, eq(bookings.id, orders.bookingId))
        .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(and(eq(orders.shopId, shopId), inArray(orders.id, orderIds))),
    () => seatPaymentsByIds(db, shopId, seatIds),
  ]);
  const byOrderId = new Map(orderRows.map((row) => [row.order.id, row]));
  return entries.flatMap((entry): LedgerRow[] => {
    if (entry.kind === "seat") {
      const seat = seats.get(entry.id);
      return seat ? [{ kind: "seat", seat }] : [];
    }
    const row = byOrderId.get(entry.id);
    return row ? [{ kind: "order", ...row }] : [];
  });
}
