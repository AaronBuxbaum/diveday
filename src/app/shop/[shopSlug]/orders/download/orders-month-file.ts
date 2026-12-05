import type { DbExecutor } from "@/db/client";
import { listSeatPaymentsForExport } from "@/db/money/seat-payments";
import { queryAll } from "@/db/platform/query-helpers";
import { listOrderLinesForExport, ORDER_EXPORT_MAX_LINES } from "@/features/money/order-export";
import { type MonthRef, monthKey } from "@/lib/time/calendar";
import { shopMonthBounds } from "@/lib/time/zoned";
import { ordersCsv } from "./orders-csv";

/**
 * **One month's orders as a file** (fifth loop, item 35): the Orders CSV,
 * cut to the orders and online seat payments of one shop-local month, the
 * second of the month-end files the bookkeeper's email attaches. The same
 * readers and the same serializer as the Orders door, under a filter that is
 * only the month.
 */
export async function ordersMonthFile(
  db: DbExecutor,
  shop: { id: string; slug: string; timezone: string },
  month: MonthRef,
): Promise<{ fileName: string; csv: string }> {
  const { from, to } = shopMonthBounds(month, shop.timezone);
  const filter = { from, to };
  const [lines, seats] = await queryAll(db, [
    () => listOrderLinesForExport(db, shop.id, filter),
    () => listSeatPaymentsForExport(db, shop.id, filter, ORDER_EXPORT_MAX_LINES),
  ]);
  return {
    fileName: `diveday-orders-${shop.slug}-${monthKey(month)}.csv`,
    csv: ordersCsv(lines, seats, shop.timezone),
  };
}
