/**
 * **The Orders ledger as a bookkeeper's file**.
 *
 * One row per order line, under the same filter the Orders index is reading
 * (`shopOrderWhere`, the one `where` the list, its total and the trip pulse
 * already share), so "Download orders (CSV)" holds exactly the orders on
 * screen, across every page of them. The 84-file data export was the only
 * other way to get order rows out.
 *
 * Shop-scoped on every table it reads: the order through `shopOrderWhere`,
 * and each join on its own `shop_id`, so no row of another shop's can ride
 * along a foreign key.
 *
 * The seats divers paid for online at booking ride beside the orders
 * (`listSeatPaymentsForExport`), so the file
 * reconciles with Reports and the Stripe payout rather than leaving out the
 * shop's main revenue stream.
 */
import { and, asc, desc, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { type ShopOrderFilter, shopOrderWhere } from "@/db/money/orders";
import {
  bookings,
  includingDeleted,
  includingRehearsals,
  includingRemoved,
  orderLineItems,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";

/**
 * The most rows one download will carry. A season of a busy shop is a few
 * thousand orders; past this the right tool is the full data export, and the
 * file says so by stopping rather than by timing out.
 */
export const ORDER_EXPORT_MAX_LINES = 20_000;

export type OrderExportLine = {
  orderId: string;
  createdAt: Date;
  status: (typeof orders.$inferSelect)["status"];
  currency: string;
  totalCents: number;
  taxCents: number;
  amountPaidCents: number;
  refundedCents: number;
  /** When the money arrived; null until it has. */
  paidAt: Date | null;
  /** How it was taken: a Stripe invoice, cash, or the shop's own card machine. */
  collection: (typeof orders.$inferSelect)["collection"];
  diverName: string | null;
  tripTitle: string | null;
  tripStartsAt: Date | null;
  line: {
    kind: (typeof orderLineItems.$inferSelect)["kind"];
    description: string;
    quantity: number;
    unitAmountCents: number;
  } | null;
};

export async function listOrderLinesForExport(
  db: DbExecutor,
  shopId: string,
  filter: ShopOrderFilter,
): Promise<OrderExportLine[]> {
  const rows = await includingRehearsals(
    db
      .select({
        orderId: orders.id,
        createdAt: orders.createdAt,
        status: orders.status,
        currency: orders.currency,
        totalCents: orders.totalCents,
        taxCents: orders.taxCents,
        amountPaidCents: orders.amountPaidCents,
        refundedCents: orders.refundedCents,
        paidAt: orders.paidAt,
        collection: orders.collection,
        diverName: peopleWithRemoved.fullName,
        tripTitle: tripsWithDeleted.title,
        tripStartsAt: tripsWithDeleted.startsAt,
        lineId: orderLineItems.id,
        lineKind: orderLineItems.kind,
        lineDescription: orderLineItems.description,
        lineQuantity: orderLineItems.quantity,
        lineUnitAmountCents: orderLineItems.unitAmountCents,
      })
      .from(orders)
      // The joins `listShopOrders` makes, in its shape, so `shopOrderWhere`'s
      // name, departure and trip conditions read the same columns here.
      .leftJoin(
        includingRemoved(peopleWithRemoved),
        and(eq(peopleWithRemoved.id, orders.personId), eq(peopleWithRemoved.shopId, shopId)),
      )
      .leftJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
      .leftJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
      )
      .leftJoin(
        orderLineItems,
        and(eq(orderLineItems.orderId, orders.id), eq(orderLineItems.shopId, shopId)),
      )
      .where(shopOrderWhere(shopId, filter))
      .orderBy(
        desc(orders.createdAt),
        asc(peopleWithRemoved.fullName),
        desc(orders.id),
        asc(orderLineItems.createdAt),
        asc(orderLineItems.description),
        asc(orderLineItems.id),
      )
      .limit(ORDER_EXPORT_MAX_LINES),
    "a rehearsal seat is never invoiced",
  );
  return rows.map((row) => ({
    orderId: row.orderId,
    createdAt: row.createdAt,
    status: row.status,
    currency: row.currency,
    totalCents: row.totalCents,
    taxCents: row.taxCents,
    amountPaidCents: row.amountPaidCents,
    refundedCents: row.refundedCents,
    paidAt: row.paidAt,
    collection: row.collection,
    diverName: row.diverName,
    tripTitle: row.tripTitle,
    tripStartsAt: row.tripStartsAt,
    line:
      row.lineId !== null && row.lineKind !== null
        ? {
            kind: row.lineKind,
            description: row.lineDescription ?? "",
            quantity: row.lineQuantity ?? 1,
            unitAmountCents: row.lineUnitAmountCents ?? 0,
          }
        : null,
  }));
}
