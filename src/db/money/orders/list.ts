import { and, asc, count, desc, eq, gte, ilike, inArray, lt, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { personNameMatch } from "@/db/people/person-search";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import type { OrderStatus } from "@/db/schema";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  orderLineItems,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { containsPattern } from "@/lib/platform/like-pattern";

export type ShopOrderFilter = {
  status?: OrderStatus;
  /** Exact match — the roster/diver-record "view orders" links pass this. */
  personId?: string;
  /** Substring match against the diver's name — the imported-history filter, and this list's tests. */
  personQuery?: string;
  /**
   * **The ledger toolbar's one search box** (ADR
   * 20260827-clearwater-surface-language, decision 7): a substring matched
   * against everything a ledger row actually *shows* — the diver's name, and
   * the departure title or order description the muted middle column renders.
   *
   * Deliberately wider than `personQuery`, which the five-control filter card
   * offered under a "Diver" caption. One box replacing five controls has to
   * find what the reader is looking at; a search that silently ignored the
   * trip title a row displays would be a box that reads as broken.
   */
  q?: string;
  /**
   * Orders raised against a booking on one departure — the trip pulse's
   * awaiting-payment fact and the index link it points at.
   *
   * Matched through the order's booking, never a column on `orders`: an order
   * belongs to a diver and, optionally, to the booking that occasioned it, and
   * the booking is what names a trip. An order with no booking (a shop-wide
   * invoice, a gear sale) is therefore on no trip and never matches.
   */
  tripId?: string;
  /**
   * Which of the booking's seats the orders sit on. `live` is a
   * seat still on the boat (anything but cancelled, the set the roster and the
   * boat's work count); `cancelled` is an order left on a seat that was
   * released, which may still need a refund or a void. Unset is both, the
   * shop's complete ledger. An order with no booking is on neither.
   */
  seats?: "live" | "cancelled";
  /** Inclusive lower bound on `created_at`. */
  from?: Date;
  /** Exclusive upper bound on `created_at`, so a whole day/month reads as `[from, to)`. */
  to?: Date;
};

/**
 * The one `where` every read of the order index is built from — the paged
 * list, its total, and the per-trip count the trip pulse states.
 *
 * Shared rather than repeated so a count can never disagree with the list it
 * links to: the pulse says "2 orders are awaiting payment" and the Orders
 * index it opens has to show those same two rows, which only holds while both
 * ask the database the same question.
 */
export function shopOrderWhere(shopId: string, filter: ShopOrderFilter) {
  const conditions = [eq(orders.shopId, shopId)];
  if (filter.status) conditions.push(eq(orders.status, filter.status));
  if (filter.personId) conditions.push(eq(orders.personId, filter.personId));
  if (filter.personQuery) conditions.push(personNameMatch(peopleWithRemoved, filter.personQuery));
  if (filter.q) {
    // `or(...)` is only `undefined` for an empty argument list, which this is
    // not — the non-null assertion is the shape drizzle's own types force here.
    const matches = or(
      personNameMatch(peopleWithRemoved, filter.q),
      ilike(tripsWithDeleted.title, containsPattern(filter.q)),
      ilike(orders.description, containsPattern(filter.q)),
    );
    if (matches) conditions.push(matches);
  }
  if (filter.tripId) conditions.push(eq(bookings.tripId, filter.tripId));
  if (filter.seats === "live") conditions.push(seatNotCancelled);
  if (filter.seats === "cancelled") conditions.push(eq(bookings.status, "cancelled"));
  if (filter.from) conditions.push(gte(orders.createdAt, filter.from));
  if (filter.to) conditions.push(lt(orders.createdAt, filter.to));
  return and(...conditions);
}

/**
 * The shop-wide order index: every invoice the
 * shop has ever sent, filterable by status, diver, and date range — the one
 * thing "reachable only through an individual diver's payments section"
 * (Reports revenue rows, the roster's payment cells, and the command palette
 * all link here) never had before.
 */
export const ORDER_PAGE_SIZE = PAGE_SIZE.list;

/**
 * One page of the order index, newest first, plus the unfiltered-by-page total.
 *
 * Bounded for the same reason the diver roster is (`DIVER_PAGE_SIZE`): a shop
 * that has been trading for a season has thousands of invoices, and rendering
 * every one of them costs the whole table on every visit. The demo shop alone
 * seeds 323, which made this page ~17,700px tall — nobody scrolls that, and it
 * is the same query cost whether they do or not.
 *
 * Offset rather than keyset, deliberately. The sort key here is `created_at`,
 * which is not unique — the seed writes several orders in the same second — so
 * a keyset cursor on it would skip or repeat rows at every page boundary. A
 * tie-broken keyset would work, but this list is filtered and date-ranged far
 * more than it is paged past the first screen, and offset keeps "page 4 of 7"
 * honest. It is the shape every paged staff list now shares
 * (ADR 20260803-one-pagination-model). Revisit if a shop's index ever gets deep
 * enough for the offset scan to matter.
 */
export async function listShopOrders(
  db: DbExecutor,
  shopId: string,
  filter: ShopOrderFilter = {},
  page: { page?: number; pageSize?: number } = {},
) {
  const where = shopOrderWhere(shopId, filter);

  const paged = await offsetPage({
    page: page.page,
    pageSize: page.pageSize ?? ORDER_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db
        .select({ total: count() })
        .from(orders)
        // The same joins the row query makes, so the count shares the row
        // query's exact scope (ADR 20260803-one-pagination-model): a `tripId`
        // filter reads through `bookings`, and a pager whose total was
        // computed without that join would promise pages that render nothing.
        // `orders.booking_id` is a foreign key, so the left join can only ever
        // add one row per order — it never inflates the count.
        .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
        .leftJoin(bookings, eq(bookings.id, orders.bookingId))
        // And the departure, because `?q=` matches its title: a join the row
        // query makes and the count does not is precisely the pager promising
        // pages that render nothing.
        .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(where);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({ order: orders, person: peopleWithRemoved, trip: tripsWithDeleted })
        .from(orders)
        .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
        .leftJoin(bookings, eq(bookings.id, orders.bookingId))
        .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(where)
        // The diver's name, then `orders.id`, break ties on the non-unique
        // timestamp: the id so a row can never land on two pages (or on none)
        // just because it shares a second with its neighbour, the name first
        // so a frozen test clock does not hand the order to a random uuid
        .orderBy(desc(orders.createdAt), asc(peopleWithRemoved.fullName), desc(orders.id))
        .limit(limit)
        .offset(offset),
  });

  return {
    rows: paged.rows,
    total: paged.total,
    page: paged.page,
    pageSize: paged.pageSize,
    pageCount: paged.pageCount,
  };
}

/**
 * One joined row of the order index — an order, the diver it bills, and the
 * departure it was raised against, if any.
 *
 * Derived from `listShopOrders` rather than written out as
 * `{ order: Order; person: Person; trip: Trip | null }`, so the two can never
 * drift: the day ledger below re-slices exactly the rows that query returns,
 * and a column added to the select is a compile error at every consumer rather
 * than a field the ledger silently cannot see.
 */
export type ShopOrderListRow = Awaited<ReturnType<typeof listShopOrders>>["rows"][number];

/**
 * How many of one departure's orders are still awaiting payment — the trip
 * pulse's money fact ("2 orders are awaiting payment ›").
 *
 * A count rather than the rows: the pulse states a number and hands the work
 * to the Orders index, which is where an order is chased. It is deliberately
 * the *same* question that index answers under `?tripId=…&status=open` — one
 * `shopOrderWhere`, one set of joins — so the strip can never claim work the
 * page it opens does not show.
 *
 * Seats still on the boat only, by default: the count is the boat's work, and
 * an open order on a cancelled seat is a refund or a void to decide, not a
 * payment to chase. The index shows those under their own line
 * (`seats: "cancelled"`), never dropped from the ledger.
 *
 * `open` and nothing else. Stripe's `open` is precisely "invoiced, not yet
 * paid"; `void`/`uncollectible` are settled decisions and `refunded` money
 * already moved. Counting those would put a number on the pulse that no one
 * can act on, which is the one thing a fact here must never do.
 *
 * Unwindowed, unlike the index's default 90 days — a seat sold well in
 * advance can be invoiced long before the boat sails, and a fact that quietly
 * dropped those orders would read as an all clear. The link the pulse builds
 * says `range=all` for the same reason.
 */
export async function countOpenTripOrders(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  seats: "live" | "cancelled" = "live",
): Promise<number> {
  return countTripOrders(db, shopId, tripId, "open", seats);
}

/**
 * Open orders on the given seats, in one read keyed by their departure: the
 * boat's work (`src/features/crew-and-boats/boat-work/store.ts`) asks it for every departure on Today and
 * for the one the trip page opens, so the two can never count a boat's open
 * orders differently. Keyed by seat rather than by trip so it counts the same
 * seats as the boat's other work, which leaves out a cancelled seat's unpaid
 * invoice (layer 1 review). One `shopOrderWhere`, the index's own
 * joins; a trip with none is absent from the map.
 */
export async function countOpenOrdersBySeat(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (bookingIds.length === 0) return counts;
  const rows = await db
    .select({ tripId: bookings.tripId, total: count() })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    .innerJoin(bookings, eq(bookings.id, orders.bookingId))
    .where(
      and(shopOrderWhere(shopId, { status: "open" }), inArray(orders.bookingId, [...bookingIds])),
    )
    .groupBy(bookings.tripId);
  for (const row of rows) if (row.tripId) counts.set(row.tripId, row.total);
  return counts;
}

/**
 * The same count for any one status, built from the same `shopOrderWhere` as
 * the index it would link to. The schedule builder's move preview asks it for
 * `paid`, to say what money is already standing against a departure whose date
 * is about to change — deliberately not `open`, since an unpaid
 * invoice is unaffected by a move.
 */
export async function countTripOrders(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  status: OrderStatus,
  seats?: "live" | "cancelled",
): Promise<number> {
  const [counted] = await db
    .select({ total: count() })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    .leftJoin(bookings, eq(bookings.id, orders.bookingId))
    .where(shopOrderWhere(shopId, { status, tripId, seats }));
  return counted?.total ?? 0;
}

/**
 * How many orders a filter lists, ignoring the page: the Orders index's line
 * for the other half of a departure's seats ("2 more on cancelled seats")
 * counts with the filter the list is read with, so the number and the rows
 * behind its link agree.
 */
export async function countShopOrders(
  db: DbExecutor,
  shopId: string,
  filter: ShopOrderFilter,
): Promise<number> {
  const [counted] = await db
    .select({ total: count() })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    .leftJoin(bookings, eq(bookings.id, orders.bookingId))
    .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(shopOrderWhere(shopId, filter));
  return counted?.total ?? 0;
}

/**
 * How far back the index looks when nobody has said otherwise.
 *
 * The index used to load every invoice the shop had ever raised — the demo's
 * 323 across nine months, and a real shop's several thousand — for a screen
 * whose whole job is "what has been billed lately". A window is not a
 * truncation as long as it is *stated* and there is a door out of it, which is
 * what `?range=all` is (see the Orders index page). Setting `?from=`/`?to=`
 * replaces the window rather than nesting inside it.
 */
export const ORDER_DEFAULT_RANGE_DAYS = 90;

/** Payment records for one diver, used by the person-first diver workspace. */
export async function listOrdersForPerson(db: DbExecutor, shopId: string, personId: string) {
  return db
    .select({ order: orders, trip: tripsWithDeleted })
    .from(orders)
    .leftJoin(bookings, eq(bookings.id, orders.bookingId))
    .leftJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(orders.shopId, shopId), eq(orders.personId, personId)))
    .orderBy(desc(orders.createdAt), asc(orders.description), asc(orders.id));
}

export async function getOrder(db: DbExecutor, shopId: string, orderId: string) {
  const [row] = await db
    .select({
      order: orders,
      person: peopleWithRemoved,
      // **No `referralSource` here**.
      // This order page used to carry "Sent by <slug>" on its quiet meta line,
      // on the assumption — written into the comment that stood here — that
      // "the slug is the shop's own, from its own embed generator". It is not.
      // `partnerLinkUrl` writes no row, so nothing can tell a hotel's slug from
      // one an anonymous visitor invented by editing the storefront URL and
      // booking a seat, and this surface was the cheaper of the two to abuse:
      // the month's report was owner/manager and took ten bookings to displace
      // a real partner, while this page is every staff role and took one. The
      // booking left join went with it — it existed only to carry that column.
    })
    .from(orders)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  const lineItems = await db
    .select()
    .from(orderLineItems)
    .where(eq(orderLineItems.orderId, orderId));
  // Who raised it. A second lookup rather than a second join onto `people`,
  // which would need a table alias to sit alongside the diver join above; the
  // detail page reads one order, so the extra round trip buys clarity cheaply.
  // Shop-scoped as well as id-matched: `created_by_person_id` is a foreign key,
  // not a claim, but this query is never the place to widen a tenant boundary.
  const [createdBy] = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.id, row.order.createdByPersonId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .limit(1);
  // Recorded at insert, never inferred from whoever holds which role today: a
  // diver's own purchase stands as its own creator, and "by <their name>"
  // would read as a staffer having raised it.
  const boughtOnline = row.order.source === "public";
  return { ...row, lineItems, createdBy: createdBy ?? null, boughtOnline };
}
