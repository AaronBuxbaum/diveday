import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import type { Order } from "@/db/schema";
import {
  bookings,
  courses,
  includingDeleted,
  includingRemoved,
  orders,
  people,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";

/** Every person at the shop, for the new-order customer picker. */
/** Someone an order or a recorded purchase may name as its customer. */
export type OrderableCustomer = { id: string; fullName: string; email: string | null };

/** How many matches the customer picker shows at once. */
const ORDER_CUSTOMER_MATCHES = 8;

/**
 * **The customer picker's search**. It used to list every live
 * person in the shop as one `<select>`: fine at pilot size, a page of
 * thousands of options for a shop with years of divers. Now it answers a typed
 * name, email or phone (`personSearchMatch`) with the first few matches, and
 * says when there are more, so a cap never hides a diver silently. Nothing is
 * listed until something is typed.
 */
export async function searchOrderableCustomers(
  db: DbExecutor,
  shopId: string,
  query: string,
  limit = ORDER_CUSTOMER_MATCHES,
): Promise<{ customers: OrderableCustomer[]; more: boolean }> {
  const match = personSearchMatch(people, { shopId, query });
  if (!match) return { customers: [], more: false };
  const rows = await db
    .select({ id: people.id, fullName: people.fullName, email: people.email })
    .from(people)
    .where(and(eq(people.shopId, shopId), match))
    .orderBy(asc(people.fullName), asc(people.id))
    .limit(limit + 1);
  return { customers: rows.slice(0, limit), more: rows.length > limit };
}

/** The one customer a link named (`?personId=`), when it is this shop's live person. */
export async function getOrderableCustomer(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<OrderableCustomer | null> {
  const [row] = await db
    .select({ id: people.id, fullName: people.fullName, email: people.email })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** Trip/person context for a booking, so an order started from a roster shows what it's linked to. */
export async function getBookingContext(db: DbExecutor, shopId: string, bookingId: string) {
  // The course comes along so a course session can be invoiced as its two
  // catalog lines (instruction + e-learning) instead of one trip fee.
  const [row] = await db
    .select({
      booking: bookings,
      person: peopleWithRemoved,
      trip: tripsWithDeleted,
      course: courses,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/**
 * The most recent open, Stripe-invoiced order per booking — what the Today
 * queue's payment rows act on in place. A booking is absent from the map when
 * it was never invoiced through Stripe (paid at the counter, or invoicing
 * wasn't connected when the trip was booked), so the caller falls back to
 * plain roster navigation instead of rendering a control with nothing to do.
 * Batched so a page of Today rows enriches in one query.
 */
export async function openOrdersForBookings(
  db: DbExecutor,
  shopId: string,
  bookingIds: string[],
): Promise<Map<string, Order>> {
  const byBooking = new Map<string, Order>();
  if (bookingIds.length === 0) return byBooking;
  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.shopId, shopId),
        eq(orders.status, "open"),
        inArray(orders.bookingId, bookingIds),
      ),
    )
    // biome-ignore lint/plugin/timeIdOrder: only the newest open order per booking is read; nobody is shown this order.
    .orderBy(desc(orders.createdAt), desc(orders.id));
  // Newest first, so the first row seen per booking is the one still open.
  for (const row of rows) {
    if (row.bookingId && !byBooking.has(row.bookingId)) byBooking.set(row.bookingId, row);
  }
  return byBooking;
}
