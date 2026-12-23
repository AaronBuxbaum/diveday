import { and, asc, count, eq, gte, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asInteger } from "@/db/platform/sql-values";
import { orders } from "@/db/schema/index";

export type RoomChargeTotal = {
  /** The hotel the rooms belong to; null where the shop named none. */
  hotel: string | null;
  currency: string;
  /** Charged and not refunded, in `currency`'s minor units. */
  totalCents: number;
  orders: number;
};

/**
 * **The month's room charges, per hotel**: what a
 * resort center bills the front desk for. Orders charged to a room and paid
 * inside `[from, to)`, at what each still holds: refunds already come off it.
 */
export async function roomChargesByHotel(
  db: DbExecutor,
  shopId: string,
  from: Date,
  to: Date,
): Promise<RoomChargeTotal[]> {
  const rows = await db
    .select({
      hotel: orders.roomHotel,
      currency: orders.currency,
      totalCents: sql`coalesce(sum(${orders.amountPaidCents}), 0)::int`.mapWith(asInteger),
      orders: count(),
    })
    .from(orders)
    .where(
      and(
        eq(orders.shopId, shopId),
        eq(orders.collection, "room_charge"),
        gte(orders.paidAt, from),
        lt(orders.paidAt, to),
      ),
    )
    .groupBy(orders.roomHotel, orders.currency)
    .orderBy(asc(orders.roomHotel));
  return rows;
}
